import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// The temp dir must exist BEFORE the module loads: importing it builds the
// `localVectorDb` singleton, which would otherwise read/rewrite the repo-root store.
const state = await vi.hoisted(async () => {
  const { mkdtempSync: mk } = await import('fs')
  const { tmpdir: td } = await import('os')
  const { join: j } = await import('path')
  return { dir: mk(j(td(), 'zyro-vdb-')) }
})
vi.mock('electron', () => ({ default: { app: { getPath: () => state.dir } } }))

import { LocalVectorDb } from './localVectorDb'

/**
 * Toy "semantic" embedder: maps texts to concept axes, so a question can match a chunk
 * that shares NO words with it — exactly what the hash search cannot do.
 */
const CONCEPTS: [RegExp, number][] = [
  [/study|education|degree|padhai|पढ़ाई/i, 0],
  [/weakness|kamzori|improv/i, 1],
  [/salary|ctc/i, 2]
]
function toyVec(text: string): number[] {
  const v = [0, 0, 0, 0.05]
  for (const [re, i] of CONCEPTS) if (re.test(text)) v[i] = 1
  const n = Math.hypot(...v)
  return v.map((x) => x / n)
}

type FakeEmbedder = {
  ready: boolean
  embed: ReturnType<typeof vi.fn<(texts: string[], kind: string) => Promise<number[][]>>>
}

function fakeEmbedder(ready = true): FakeEmbedder {
  return {
    ready,
    embed: vi.fn(async (texts: string[], kind: string) => (void kind, texts.map(toyVec)))
  }
}

const CONTENT = [
  'Education: B.E. Information Technology, Pune University, 2017. Strong academic record in algorithms.',
  'Greatest weakness answer: I used to try to automate everything; now I first check feature stability.',
  'Salary expectation note: current CTC is 18 LPA, expected CTC is 26 LPA, notice period is 60 days.'
].join('\n\n')

describe('LocalVectorDb semantic search', () => {
  beforeEach(() => {
    state.dir = mkdtempSync(join(tmpdir(), 'zyro-vdb-'))
  })

  it('finds a chunk by meaning once the model is ready (no shared words)', async () => {
    const emb = fakeEmbedder()
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_notes', CONTENT)
    await db.embedPending()
    const hits = await db.search('आपने अपनी पढ़ाई कहाँ से की है?', 3)
    expect(hits[0]).toMatch(/^Education/)
    // ratio 0.9 keeps unrelated chunks out
    expect(hits).toHaveLength(1)
    // queries are embedded as 'query', chunks as 'passage'
    expect(emb.embed.mock.calls.at(-1)![1]).toBe('query')
    expect(emb.embed.mock.calls[0][1]).toBe('passage')
  })

  it('uses the hash search while the model is not ready', async () => {
    const emb = fakeEmbedder(false)
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_notes', CONTENT)
    await db.embedPending()
    const hits = await db.search('expected CTC notice period', 3)
    expect(hits[0]).toMatch(/^Salary/)
    expect(emb.embed).not.toHaveBeenCalled()
  })

  it('falls back to the hash search if a query embedding throws', async () => {
    const emb = fakeEmbedder()
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_notes', CONTENT)
    await db.embedPending()
    emb.embed.mockRejectedValueOnce(new Error('boom'))
    const hits = await db.search('expected CTC notice period', 3)
    expect(hits[0]).toMatch(/^Salary/)
  })

  it('backfills chunks indexed before the model was available', async () => {
    const emb = fakeEmbedder(false)
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_notes', CONTENT)
    emb.ready = true
    // not embedded yet -> hash path (no query embed)
    await db.search('weakness', 3)
    expect(emb.embed).not.toHaveBeenCalled()
    await db.embedPending()
    const hits = await db.search('What is one area you are still improving in?', 3)
    expect(hits[0]).toMatch(/^Greatest weakness/)
  })

  it('persists semantic vectors and reloads them', async () => {
    const emb = fakeEmbedder()
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_notes', CONTENT)
    await db.embedPending()
    const reloaded = new LocalVectorDb(emb)
    emb.embed.mockClear()
    const hits = await reloaded.search('Where did you study?', 3)
    expect(hits[0]).toMatch(/^Education/)
    expect(emb.embed).toHaveBeenCalledTimes(1) // only the query, chunks came from disk
  })

  it('respects the source filter in semantic mode', async () => {
    const emb = fakeEmbedder()
    const db = new LocalVectorDb(emb)
    db.indexContent('kb_a', CONTENT)
    db.indexContent('kb_b', 'Education: MBA from Some Other College.')
    await db.embedPending()
    const hits = await db.search('Where did you study?', 3, ['kb_b'])
    expect(hits).toEqual(['Education: MBA from Some Other College.'])
  })
})
