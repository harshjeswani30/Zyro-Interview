import { describe, it, expect } from 'vitest'
import { verifyGatewayToken, isPathAllowedForScope } from './gatewayToken'

const SECRET = 'test-hmac-secret'

async function sign(payload: string, secret = SECRET): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const future = (): number => Date.now() + 60_000
const past = (): number => Date.now() - 1_000

describe('verifyGatewayToken', () => {
  it('accepts a legacy 3-part token as full scope', async () => {
    const exp = future()
    const token = `user-1:${exp}:${await sign(`user-1:${exp}`)}`
    expect(await verifyGatewayToken(token, SECRET)).toEqual({ userId: 'user-1', scope: 'full' })
  })

  it('accepts a 4-part stt token as stt scope', async () => {
    const exp = future()
    const token = `user-1:${exp}:stt:${await sign(`user-1:${exp}:stt`)}`
    expect(await verifyGatewayToken(token, SECRET)).toEqual({ userId: 'user-1', scope: 'stt' })
  })

  it('rejects an stt token re-labelled as full by dropping the scope part', async () => {
    // The signature covers the scope, so stripping it must not yield a full token.
    const exp = future()
    const sttSig = await sign(`user-1:${exp}:stt`)
    expect(await verifyGatewayToken(`user-1:${exp}:${sttSig}`, SECRET)).toBeNull()
  })

  it('rejects an unknown scope even when correctly signed', async () => {
    const exp = future()
    const token = `user-1:${exp}:admin:${await sign(`user-1:${exp}:admin`)}`
    expect(await verifyGatewayToken(token, SECRET)).toBeNull()
  })

  it('rejects expired tokens of either shape', async () => {
    const exp = past()
    expect(await verifyGatewayToken(`user-1:${exp}:${await sign(`user-1:${exp}`)}`, SECRET)).toBeNull()
    expect(await verifyGatewayToken(`user-1:${exp}:stt:${await sign(`user-1:${exp}:stt`)}`, SECRET)).toBeNull()
  })

  it('rejects a token signed with another secret', async () => {
    const exp = future()
    expect(await verifyGatewayToken(`user-1:${exp}:${await sign(`user-1:${exp}`, 'other')}`, SECRET)).toBeNull()
  })

  it('rejects malformed tokens', async () => {
    expect(await verifyGatewayToken('', SECRET)).toBeNull()
    expect(await verifyGatewayToken('a:b', SECRET)).toBeNull()
    expect(await verifyGatewayToken('a:b:c:d:e', SECRET)).toBeNull()
    expect(await verifyGatewayToken(`user-1:notanumber:${await sign('user-1:notanumber')}`, SECRET)).toBeNull()
  })
})

describe('isPathAllowedForScope', () => {
  it('lets a full token use every gateway route', () => {
    for (const p of ['/gateway/llm', '/gateway/vision', '/gateway/stt', '/gateway/stt-stream', '/gateway/resume-refine']) {
      expect(isPathAllowedForScope('full', p)).toBe(true)
    }
  })

  it('limits an stt token to speech-to-text routes', () => {
    expect(isPathAllowedForScope('stt', '/gateway/stt')).toBe(true)
    expect(isPathAllowedForScope('stt', '/gateway/stt-stream')).toBe(true)
    for (const p of ['/gateway/llm', '/gateway/vision', '/gateway/resume-refine', '/gateway/analyze', '/gateway/embeddings', '/gateway/stt/../llm', '/gateway/sttx']) {
      expect(isPathAllowedForScope('stt', p)).toBe(false)
    }
  })
})
