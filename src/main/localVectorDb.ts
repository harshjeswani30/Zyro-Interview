// localVectorDb.ts - Fast On-Device Vector Store for Interview Content & Notes

import electron from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { selectRelevantChunks } from './vectorRelevance'
import { EMBED_MODEL, semanticEmbedder, type SemanticEmbedder } from './semanticEmbedder'

export interface VectorChunk {
  id: string
  text: string
  source: string
  embedding: number[]
  /** On-device multilingual embedding (see semanticEmbedder.ts); absent until computed. */
  semantic?: number[]
}

interface VectorStoreData {
  chunks: VectorChunk[]
  /** Model id the `semantic` vectors were made with; vectors of another model are dropped. */
  semanticModel?: string
}

const STOP_TOKENS = ['the', 'and', 'for', 'with', 'what', 'how', 'kya', 'hai', 'aap', 'kaise', 'hota', 'hoti', 'mein', 'karo', 'tell', 'about']

/** Semantic mode: a chunk travels with the best hit only if it scores >= 90% of it. */
const SEMANTIC_RATIO = 0.9
/** Semantic mode: weight of the keyword-overlap boost (exact names / tech terms). */
const SEMANTIC_KEYWORD_WEIGHT = 0.5 / 3
const EMBED_BATCH = 16

/**
 * The store holds the user's resume and notes as plain text, so on disk it is
 * encrypted with Electron's safeStorage (DPAPI on Windows, Keychain on macOS) in
 * `zyro_local_vectors.enc`. Where safeStorage is unavailable (no OS keyring, and
 * in tests) it falls back to the old plain `zyro_local_vectors.json`. A plain file
 * left by an older build is migrated to the encrypted one and deleted.
 *
 * Loading is lazy: the singleton is built at import time, before `app.ready`, and
 * safeStorage cannot decrypt until then. Every public entry point calls
 * `ensureLoaded()`; all of them run from IPC or after the embedder is ready.
 */
const ENCRYPTED_FILE = 'zyro_local_vectors.enc'
const LEGACY_PLAIN_FILE = 'zyro_local_vectors.json'

export class LocalVectorDb {
  private encPath: string
  private plainPath: string
  private data: VectorStoreData = { chunks: [] }
  private loaded = false
  /** Set when an encrypted store exists but cannot be decrypted right now: never overwrite it. */
  private writeBlocked = false
  private embedding = false
  private embedAgain = false

  constructor(private readonly embedder: Pick<SemanticEmbedder, 'ready' | 'embed'> = semanticEmbedder) {
    const app = electron?.app
    const userDataPath = app?.getPath ? app.getPath('userData') : process.cwd()
    this.encPath = path.join(userDataPath, ENCRYPTED_FILE)
    this.plainPath = path.join(userDataPath, LEGACY_PLAIN_FILE)
  }

  private canEncrypt(): boolean {
    try {
      return !!electron?.safeStorage?.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    this.load()
  }

  private readStore(): { raw: string | null; fromPlain: boolean } {
    if (fs.existsSync(this.encPath)) {
      if (!this.canEncrypt()) {
        console.error('[LocalVectorDb] Encrypted store present but safeStorage is unavailable; leaving it untouched.')
        this.writeBlocked = true
        return { raw: null, fromPlain: false }
      }
      return { raw: electron.safeStorage.decryptString(fs.readFileSync(this.encPath)), fromPlain: false }
    }
    if (fs.existsSync(this.plainPath)) return { raw: fs.readFileSync(this.plainPath, 'utf-8'), fromPlain: true }
    return { raw: null, fromPlain: false }
  }

  private load(): void {
    try {
      const { raw, fromPlain } = this.readStore()
      if (raw) {
        this.data = JSON.parse(raw)
        // Migration: if embeddings were generated with old 128-dim, clear them
        // (new embeddings are 256-dim for better Hindi/multilingual support)
        const firstChunk = this.data.chunks?.[0]
        if (firstChunk && firstChunk.embedding.length !== 256) {
          console.log('[LocalVectorDb] Detected old 128-dim embeddings. Clearing for 256-dim upgrade...')
          this.data = { chunks: [] }
          this.save()
        }
        if (this.data.semanticModel !== EMBED_MODEL.id) {
          for (const c of this.data.chunks || []) delete c.semantic
          this.data.semanticModel = EMBED_MODEL.id
        }
        // An older build's plain-text store: rewrite it encrypted (save() deletes the plain file).
        if (fromPlain && this.canEncrypt()) this.save()
      }
    } catch (err) {
      console.error('[LocalVectorDb] Error loading vector file:', err)
      this.data = { chunks: [] }
      // Unreadable encrypted store (e.g. a different OS user's key): keep it, don't clobber it.
      if (fs.existsSync(this.encPath)) this.writeBlocked = true
    }
  }

  private save(): void {
    if (this.writeBlocked) return
    try {
      const json = JSON.stringify(this.data)
      if (this.canEncrypt()) {
        fs.writeFileSync(this.encPath, electron.safeStorage.encryptString(json))
        if (fs.existsSync(this.plainPath)) fs.unlinkSync(this.plainPath)
      } else {
        fs.writeFileSync(this.plainPath, json, 'utf-8')
      }
    } catch (err) {
      console.error('[LocalVectorDb] Error saving vector file:', err)
    }
  }

  // Local embedding generator - supports Hindi, Devanagari, and English
  private generateLocalEmbedding(text: string): number[] {
    // Normalize: lowercase, keep alphanumeric + Devanagari (Hindi) characters
    // Unicode range for Devanagari: \u0900-\u097F
    const normalized = text.toLowerCase().replace(/[^\w\s\u0900-\u097F]/g, ' ')
    const words = normalized.split(/\s+/).filter(Boolean)
    const dim = 256  // Increased from 128 to 256 for better representation
    const vec = new Array(dim).fill(0)

    for (const word of words) {
      let hash = 5381  // djb2 hash seed — more uniform distribution
      for (let i = 0; i < word.length; i++) {
        hash = ((hash << 5) + hash) + word.charCodeAt(i)
        hash |= 0  // Convert to 32bit int
      }
      const idx = Math.abs(hash) % dim
      vec[idx] += 1

      // Also add character bigrams for better Hindi word similarity
      for (let i = 0; i < word.length - 1; i++) {
        const bigram = word.charCodeAt(i) * 31 + word.charCodeAt(i + 1)
        const bigramIdx = Math.abs(bigram) % dim
        vec[bigramIdx] += 0.5
      }
    }

    // L2 Normalize vector
    const norm = Math.sqrt(vec.reduce((sum, val) => sum + val * val, 0)) || 1
    return vec.map((val) => val / norm)
  }

  // Index text by splitting into semantic chunks (~300 chars)
  public indexContent(source: string, content: string): number {
    this.ensureLoaded()
    if (!content || !content.trim()) return 0

    // Filter out old chunks from same source
    this.data.chunks = this.data.chunks.filter((c) => c.source !== source)

    // Semantic & Sliding-Window chunking for large documents (handles 150+ pages easily)
    const rawParagraphs = content
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p.length > 15)

    const chunks: string[] = []
    for (const p of rawParagraphs) {
      if (p.length <= 800) {
        chunks.push(p)
      } else {
        // Sub-chunk large paragraphs into ~600 char overlapping windows
        let start = 0
        while (start < p.length) {
          const slice = p.substring(start, start + 650).trim()
          if (slice.length > 20) chunks.push(slice)
          start += 450
        }
      }
    }

    let count = 0
    for (const textChunk of chunks) {
      const embedding = this.generateLocalEmbedding(textChunk)
      this.data.chunks.push({
        id: `${source}_${Date.now()}_${count}`,
        text: textChunk,
        source,
        embedding
      })
      count++
    }

    this.save()
    console.log(`[LocalVectorDb] Indexed ${count} chunks for source "${source}". Total store size: ${this.data.chunks.length}`)
    void this.embedPending()
    return count
  }

  /**
   * Compute semantic vectors for every chunk that lacks one (new uploads, and the
   * whole existing store the first time the model becomes available). Runs in the
   * background; search keeps using the hash path until the searched pool is covered.
   */
  public async embedPending(): Promise<void> {
    this.ensureLoaded()
    if (!this.embedder.ready) return
    if (this.embedding) {
      this.embedAgain = true
      return
    }
    this.embedding = true
    try {
      do {
        this.embedAgain = false
        const pending = this.data.chunks.filter((c) => !c.semantic)
        for (let i = 0; i < pending.length; i += EMBED_BATCH) {
          const batch = pending.slice(i, i + EMBED_BATCH)
          const vecs = await this.embedder.embed(batch.map((c) => c.text), 'passage')
          // A chunk may have been cleared/replaced while we were embedding.
          batch.forEach((c, k) => {
            if (this.data.chunks.includes(c)) c.semantic = vecs[k]
          })
        }
        if (pending.length) {
          this.data.semanticModel = EMBED_MODEL.id
          this.save()
          console.log(`[LocalVectorDb] Semantic vectors computed for ${pending.length} chunks.`)
        }
      } while (this.embedAgain)
    } catch (err) {
      console.error('[LocalVectorDb] Semantic embedding failed, hash search stays active:', err)
    } finally {
      this.embedding = false
    }
  }

  private keywordBoost(queryTokens: string[], chunkText: string): number {
    const chunkLower = chunkText.toLowerCase()
    let boost = 0
    for (const token of queryTokens) {
      if (chunkLower.includes(token)) boost += 0.3
    }
    return boost
  }

  // Hybrid search:
  //   - semantic mode (on-device model ready AND every chunk in the pool embedded):
  //     cosine of multilingual embeddings + a light keyword boost;
  //   - otherwise the original hash embedding + keyword boost, unchanged.
  public async search(query: string, topK: number = 3, sources?: string[]): Promise<string[]> {
    this.ensureLoaded()
    if (!query || !query.trim() || this.data.chunks.length === 0) return []
    const pool = sources ? this.data.chunks.filter((c) => sources.includes(c.source)) : this.data.chunks
    if (pool.length === 0) return []

    // Extract query keywords (ignore very short stop tokens)
    const queryTokens = query
      .toLowerCase()
      .replace(/[^\w\s\u0900-\u097F]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP_TOKENS.includes(t))

    if (this.embedder.ready && pool.every((c) => c.semantic)) {
      try {
        const [qv] = await this.embedder.embed([query], 'query')
        const scored = pool.map((chunk) => {
          const v = chunk.semantic!
          let dot = 0
          for (let i = 0; i < qv.length; i++) dot += qv[i] * v[i]
          return { text: chunk.text, score: dot + SEMANTIC_KEYWORD_WEIGHT * this.keywordBoost(queryTokens, chunk.text) }
        })
        return selectRelevantChunks(scored, topK, { floor: 0, ratio: SEMANTIC_RATIO })
      } catch (err) {
        console.error('[LocalVectorDb] Semantic search failed, using hash search:', err)
      }
    }

    const queryVec = this.generateLocalEmbedding(query)
    const scored = pool.map((chunk) => {
      let dot = 0
      for (let i = 0; i < queryVec.length; i++) {
        dot += queryVec[i] * (chunk.embedding[i] || 0)
      }
      // Keyword boost for cross-lingual / tech terms matching
      return { text: chunk.text, score: dot + this.keywordBoost(queryTokens, chunk.text) }
    })

    return selectRelevantChunks(scored, topK)
  }

  public clearSource(source: string): void {
    this.ensureLoaded()
    this.data.chunks = this.data.chunks.filter((c) => c.source !== source)
    this.save()
  }
}

export const localVectorDb = new LocalVectorDb()
