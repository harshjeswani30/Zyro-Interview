import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// A stand-in safeStorage: reversible, but the ciphertext must not contain the plaintext.
const state = await vi.hoisted(async () => {
  const { mkdtempSync: mk } = await import('fs')
  const { tmpdir: td } = await import('os')
  const { join: j } = await import('path')
  return { dir: mk(j(td(), 'zyro-vdb-enc-')), available: true }
})
vi.mock('electron', () => ({
  default: {
    app: { getPath: () => state.dir },
    safeStorage: {
      isEncryptionAvailable: () => state.available,
      encryptString: (s: string) => Buffer.from('ENC1' + Buffer.from(s, 'utf-8').toString('base64'), 'utf-8'),
      decryptString: (b: Buffer) => {
        const t = b.toString('utf-8')
        if (!t.startsWith('ENC1')) throw new Error('not ciphertext')
        return Buffer.from(t.slice(4), 'base64').toString('utf-8')
      }
    }
  }
}))

import { LocalVectorDb } from './localVectorDb'

const SECRET = 'Salary expectation: current CTC is 18 LPA, expected 26 LPA.'
const notReady = { ready: false, embed: vi.fn() }

describe('LocalVectorDb at-rest encryption', () => {
  beforeEach(() => {
    state.dir = mkdtempSync(join(tmpdir(), 'zyro-vdb-enc-'))
    state.available = true
  })

  it('writes only the encrypted store, and it does not contain the text', () => {
    new LocalVectorDb(notReady).indexContent('kb_notes', SECRET)
    const enc = join(state.dir, 'zyro_local_vectors.enc')
    expect(existsSync(enc)).toBe(true)
    expect(existsSync(join(state.dir, 'zyro_local_vectors.json'))).toBe(false)
    expect(readFileSync(enc, 'utf-8')).not.toContain('18 LPA')
  })

  it('reads its own encrypted store back', async () => {
    new LocalVectorDb(notReady).indexContent('kb_notes', SECRET)
    const hits = await new LocalVectorDb(notReady).search('salary CTC expectation', 1)
    expect(hits[0]).toContain('18 LPA')
  })

  it('migrates a plain store from an older build, then deletes it', async () => {
    const embedding = new Array(256).fill(0)
    embedding[0] = 1
    const plain = join(state.dir, 'zyro_local_vectors.json')
    writeFileSync(plain, JSON.stringify({ chunks: [{ id: 'a', text: SECRET, source: 'kb_notes', embedding }] }))

    const hits = await new LocalVectorDb(notReady).search('salary CTC', 1)
    expect(hits[0]).toContain('18 LPA')
    expect(existsSync(plain)).toBe(false)
    expect(readFileSync(join(state.dir, 'zyro_local_vectors.enc'), 'utf-8')).not.toContain('18 LPA')
  })

  it('never overwrites an encrypted store it cannot decrypt', () => {
    new LocalVectorDb(notReady).indexContent('kb_notes', SECRET)
    const enc = join(state.dir, 'zyro_local_vectors.enc')
    const before = readFileSync(enc)

    state.available = false
    new LocalVectorDb(notReady).indexContent('kb_other', 'Something else entirely, long enough to index.')
    expect(readFileSync(enc).equals(before)).toBe(true)
    expect(existsSync(join(state.dir, 'zyro_local_vectors.json'))).toBe(false)
  })
})
