// semanticEmbedder.ts — on-device multilingual text embeddings for local RAG.
//
// The hash embedding in localVectorDb only matches shared words, so a question asked
// in other words or in another language ("Where did you study?" vs "Education",
// Hindi/Spanish/Japanese questions vs English notes) missed the right chunk. A local
// benchmark (39 questions, 10 languages) measured: hash search 67% → this model + the
// keyword boost 90% of questions got the right chunk, at ~5 ms per query, no network.
//
// The model is NOT shipped in the installer. On first launch it is downloaded once
// into userData (pinned revision, every file SHA-256 verified, resumable). Until it is
// ready — or if anything fails — localVectorDb keeps using the hash search.

import electron from 'electron'
import { createHash } from 'crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  readFileSync,
  writeFileSync
} from 'fs'
import { join, dirname } from 'path'
import { Readable } from 'stream'
import { pipeline as streamPipeline } from 'stream/promises'

export const EMBED_MODEL = {
  id: 'Xenova/multilingual-e5-small',
  revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
  dims: 384,
  files: [
    {
      path: 'config.json',
      size: 658,
      sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1'
    },
    {
      path: 'tokenizer_config.json',
      size: 443,
      sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b'
    },
    {
      path: 'tokenizer.json',
      size: 17082730,
      sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'
    },
    {
      path: 'onnx/model_quantized.onnx',
      size: 118308185,
      sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'
    }
  ]
} as const

/** Where the pinned files are fetched from. Swap to self-hosted mirror if ever needed. */
export const MODEL_BASE_URL = `https://huggingface.co/${EMBED_MODEL.id}/resolve/${EMBED_MODEL.revision}/`

export type EmbedderState = 'idle' | 'downloading' | 'loading' | 'ready' | 'failed'
type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<Response>
type ModelFile = { path: string; size: number; sha256: string }
type Extractor = (texts: string[], opts: object) => Promise<{ tolist(): number[][] }>

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256')
  await streamPipeline(createReadStream(file), h)
  return h.digest('hex')
}

/**
 * Download one pinned file into `dir` atomically: bytes go to `<file>.part` (resumed
 * with a Range request if a previous attempt was cut off), the hash is checked, and
 * only then is it renamed into place. A wrong hash deletes the partial file.
 */
export async function downloadVerified(
  dir: string,
  f: ModelFile,
  fetchImpl: FetchLike,
  baseUrl = MODEL_BASE_URL
): Promise<void> {
  const target = join(dir, f.path)
  const part = `${target}.part`
  mkdirSync(dirname(target), { recursive: true })

  let have = existsSync(part) ? statSync(part).size : 0
  if (have > f.size) {
    rmSync(part)
    have = 0
  }
  if (have < f.size) {
    const headers: Record<string, string> = have ? { Range: `bytes=${have}-` } : {}
    const res = await fetchImpl(baseUrl + f.path, {
      headers,
      signal: AbortSignal.timeout(30 * 60_000)
    })
    if (!res.ok || !res.body) throw new Error(`download ${f.path}: HTTP ${res.status}`)
    const append = have > 0 && res.status === 206
    await streamPipeline(
      Readable.fromWeb(res.body as never),
      createWriteStream(part, { flags: append ? 'a' : 'w' })
    )
  }

  const size = statSync(part).size
  const hash = size === f.size ? await sha256File(part) : ''
  if (hash !== f.sha256) {
    rmSync(part, { force: true })
    throw new Error(`download ${f.path}: integrity check failed (size ${size}/${f.size})`)
  }
  renameSync(part, target)
}

export class SemanticEmbedder {
  state: EmbedderState = 'idle'
  lastError = ''
  private extractor: Extractor | null = null
  private starting: Promise<void> | null = null
  private readyListeners: (() => void)[] = []

  constructor(
    private readonly modelsRoot: () => string,
    private readonly fetchImpl: () => FetchLike,
    private readonly loadExtractor: (
      modelsRoot: string
    ) => Promise<Extractor> = defaultLoadExtractor
  ) {}

  get modelDir(): string {
    return join(this.modelsRoot(), EMBED_MODEL.id)
  }

  get ready(): boolean {
    return this.state === 'ready' && this.extractor !== null
  }

  onReady(fn: () => void): void {
    if (this.ready) fn()
    else this.readyListeners.push(fn)
  }

  /** Marker written after a full verification, so later launches skip re-hashing 135 MB. */
  private get markerFile(): string {
    return join(this.modelDir, '.verified.json')
  }

  private isVerified(): boolean {
    try {
      const m = JSON.parse(readFileSync(this.markerFile, 'utf8'))
      return (
        m.revision === EMBED_MODEL.revision &&
        EMBED_MODEL.files.every(
          (f) =>
            existsSync(join(this.modelDir, f.path)) &&
            statSync(join(this.modelDir, f.path)).size === f.size
        )
      )
    } catch {
      return false
    }
  }

  /** Download (first run only) and load the model. Safe to call repeatedly. */
  start(): Promise<void> {
    if (this.ready) return Promise.resolve()
    if (this.starting) return this.starting
    this.starting = (async () => {
      try {
        if (!this.isVerified()) {
          this.state = 'downloading'
          console.log(
            '[SemanticEmbedder] Downloading on-device embedding model (one-time, ~135 MB)...'
          )
          for (const f of EMBED_MODEL.files) {
            const target = join(this.modelDir, f.path)
            if (
              existsSync(target) &&
              statSync(target).size === f.size &&
              (await sha256File(target)) === f.sha256
            )
              continue
            rmSync(target, { force: true })
            await downloadVerified(this.modelDir, f, this.fetchImpl())
          }
          writeFileSync(this.markerFile, JSON.stringify({ revision: EMBED_MODEL.revision }))
        }
        this.state = 'loading'
        this.extractor = await this.loadExtractor(this.modelsRoot())
        this.state = 'ready'
        console.log('[SemanticEmbedder] Ready.')
        const listeners = this.readyListeners.splice(0)
        for (const fn of listeners) {
          try {
            fn()
          } catch (e) {
            console.error('[SemanticEmbedder] ready listener failed:', e)
          }
        }
      } catch (err) {
        this.state = 'failed'
        this.lastError = err instanceof Error ? err.message : String(err)
        console.error('[SemanticEmbedder] Unavailable, hash search stays active:', this.lastError)
      } finally {
        this.starting = null
      }
    })()
    return this.starting
  }

  /** L2-normalised vectors. e5 models need the "query: " / "passage: " prefixes. */
  async embed(texts: string[], kind: 'query' | 'passage'): Promise<number[][]> {
    if (!this.extractor) throw new Error('embedder not ready')
    const prefix = kind === 'query' ? 'query: ' : 'passage: '
    const out: number[][] = []
    for (const t of texts) {
      const res = await this.extractor([prefix + t], { pooling: 'mean', normalize: true })
      // 5 decimals keeps cosine scores identical to 4 places and halves the JSON size.
      out.push(res.tolist()[0].map((v) => Math.round(v * 1e5) / 1e5))
    }
    return out
  }
}

async function defaultLoadExtractor(modelsRoot: string): Promise<Extractor> {
  const tf = await import('@huggingface/transformers')
  tf.env.allowRemoteModels = false
  tf.env.allowLocalModels = true
  tf.env.localModelPath =
    modelsRoot.endsWith('/') || modelsRoot.endsWith('\\') ? modelsRoot : `${modelsRoot}/`
  const extractor = await tf.pipeline('feature-extraction', EMBED_MODEL.id, {
    dtype: 'q8',
    // Stay light on CPU while a video call is running.
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 }
  })
  return extractor as unknown as Extractor
}

export const semanticEmbedder = new SemanticEmbedder(
  () => join(electron?.app?.getPath ? electron.app.getPath('userData') : process.cwd(), 'models'),
  () =>
    electron?.net?.fetch
      ? (electron.net.fetch.bind(electron.net) as unknown as FetchLike)
      : (fetch as unknown as FetchLike)
)
