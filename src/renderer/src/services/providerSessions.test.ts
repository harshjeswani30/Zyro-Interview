import { describe, it, expect } from 'vitest'
import {
  LINKED_KEY,
  mergeLinked,
  providersNeedingReconnect,
  readLinkedProviders,
  startupReconnectMessage,
  writeLinkedProviders,
  type SessionCheckResult
} from './providerSessions'

function memStorage(init: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map(Object.entries(init))
  return {
    getItem: (k) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k, v) => void m.set(k, v)
  }
}

const check = (r: Partial<SessionCheckResult>): SessionCheckResult => ({
  chatgpt: 'disconnected',
  claude: 'disconnected',
  gemini: 'disconnected',
  glm: 'disconnected',
  ...r
})

describe('linked providers', () => {
  it('round-trips and ignores junk', () => {
    const s = memStorage()
    writeLinkedProviders(s, ['glm', 'chatgpt'])
    expect(readLinkedProviders(s)).toEqual(['chatgpt', 'glm'])
    s.setItem(LINKED_KEY, JSON.stringify(['claude', 'nope', 3]))
    expect(readLinkedProviders(s)).toEqual(['claude'])
  })

  it('falls back to the old per-provider flags on first launch', () => {
    const s = memStorage({
      zyro_chatgpt_connected: 'true',
      zyro_claude_connected: 'false',
      zyro_glm_connected: 'true'
    })
    expect(readLinkedProviders(s)).toEqual(['chatgpt', 'glm'])
  })

  it('an account that validates is remembered as linked', () => {
    expect(mergeLinked(['chatgpt'], check({ claude: 'valid' }))).toEqual(['chatgpt', 'claude'])
  })
})

describe('reconnect prompt', () => {
  it('flags an expired AND a cleared (disconnected) linked account', () => {
    const r = check({ chatgpt: 'expired', claude: 'valid', gemini: 'disconnected' })
    expect(providersNeedingReconnect(['chatgpt', 'claude', 'gemini'], r)).toEqual([
      'chatgpt',
      'gemini'
    ])
  })

  it('never nags about an account the user never linked', () => {
    expect(startupReconnectMessage(true, ['chatgpt'], check({ chatgpt: 'valid' }))).toBeNull()
  })

  it('names every broken account and which one still works', () => {
    const msg = startupReconnectMessage(
      true,
      ['chatgpt', 'claude', 'gemini'],
      check({ chatgpt: 'expired', claude: 'valid', gemini: 'disconnected' })
    )
    expect(msg).toContain('ChatGPT and Gemini are no longer connected')
    expect(msg).toContain('Zyro will use Claude')
  })

  it('says so when nothing works', () => {
    const msg = startupReconnectMessage(true, ['claude'], check({ claude: 'expired' }))
    expect(msg).toContain('Claude is no longer connected')
    expect(msg).toContain('No account is working')
  })

  it('asks to connect when on own accounts with nothing linked', () => {
    expect(startupReconnectMessage(true, [], check({}))).toContain('No own account is connected')
  })

  it('stays quiet on the Zyro gateway', () => {
    expect(startupReconnectMessage(false, ['chatgpt'], check({ chatgpt: 'expired' }))).toBeNull()
  })
})
