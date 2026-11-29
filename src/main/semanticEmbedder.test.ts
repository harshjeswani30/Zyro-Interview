import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ default: {} }))

import { downloadVerified, SemanticEmbedder, EMBED_MODEL } from './semanticEmbedder'

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const BYTES = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'.repeat(100))
const FILE = { path: 'onnx/model.onnx', size: BYTES.length, sha256: sha(BYTES) }

/** Fake server that honours Range requests. */
type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>

function fakeFetch(body: Buffer, calls: { range?: string }[] = []): ReturnType<typeof vi.fn<FetchFn>> {
  return vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
    const range = init?.headers?.Range
    calls.push({ range })
    const from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0
    return new Response(new Uint8Array(body.subarray(from)), { status: range ? 206 : 200 })
  })
}

describe('downloadVerified', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zyro-emb-'))
  })

  it('downloads, verifies the hash and renames into place', async () => {
    await downloadVerified(dir, FILE, fakeFetch(BYTES), 'https://x/')
    expect(readFileSync(join(dir, FILE.path)).equals(BYTES)).toBe(true)
    expect(existsSync(join(dir, FILE.path + '.part'))).toBe(false)
  })

  it('resumes an interrupted download with a Range request', async () => {
    mkdirSync(join(dir, 'onnx'), { recursive: true })
    writeFileSync(join(dir, FILE.path + '.part'), BYTES.subarray(0, 1000))
    const calls: { range?: string }[] = []
    await downloadVerified(dir, FILE, fakeFetch(BYTES, calls), 'https://x/')
    expect(calls[0].range).toBe('bytes=1000-')
    expect(readFileSync(join(dir, FILE.path)).equals(BYTES)).toBe(true)
  })

  it('rejects and deletes a file whose hash does not match', async () => {
    const tampered = Buffer.from(BYTES)
    tampered[5] = 0
    await expect(downloadVerified(dir, FILE, fakeFetch(tampered), 'https://x/')).rejects.toThrow(
      /integrity/
    )
    expect(existsSync(join(dir, FILE.path))).toBe(false)
    expect(existsSync(join(dir, FILE.path + '.part'))).toBe(false)
  })

  it('fails on an HTTP error', async () => {
    const f = vi.fn(async () => new Response('nope', { status: 404 }))
    await expect(downloadVerified(dir, FILE, f, 'https://x/')).rejects.toThrow(/404/)
  })
})

describe('SemanticEmbedder', () => {
  it('a failed download leaves it in "failed" (callers fall back to hash search)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zyro-emb-'))
    const e = new SemanticEmbedder(
      () => dir,
      () => vi.fn(async () => new Response('x', { status: 500 }))
    )
    await e.start()
    expect(e.state).toBe('failed')
    expect(e.ready).toBe(false)
    await expect(e.embed(['x'], 'query')).rejects.toThrow()
  })

  it('skips the download when the verified marker matches, loads and fires onReady', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zyro-emb-'))
    const modelDir = join(dir, EMBED_MODEL.id)
    // Fake the on-disk files at the right sizes (sparse content is fine: marker short-circuits hashing).
    for (const f of EMBED_MODEL.files) {
      mkdirSync(join(modelDir, f.path, '..'), { recursive: true })
      writeFileSync(join(modelDir, f.path), Buffer.alloc(f.size))
    }
    writeFileSync(
      join(modelDir, '.verified.json'),
      JSON.stringify({ revision: EMBED_MODEL.revision })
    )
    const fetchSpy = vi.fn()
    const extractor = vi.fn(async (texts: string[]) => ({
      tolist: () => texts.map(() => [0.123456789, 0.5])
    }))
    const e = new SemanticEmbedder(
      () => dir,
      () => fetchSpy,
      async () => extractor
    )
    const ready = vi.fn()
    e.onReady(ready)
    await e.start()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(e.ready).toBe(true)
    expect(ready).toHaveBeenCalledOnce()
    expect(await e.embed(['hello'], 'query')).toEqual([[0.12346, 0.5]])
    expect(extractor.mock.calls[0][0]).toEqual(['query: hello'])
    await e.embed(['doc'], 'passage')
    expect(extractor.mock.calls[1][0]).toEqual(['passage: doc'])
  })
})
