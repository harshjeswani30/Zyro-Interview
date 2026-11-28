/**
 * Gateway tokens, issued by the `generate-gateway-token` Supabase Edge Function and
 * signed with GATEWAY_HMAC_SECRET (HMAC-SHA256, hex):
 *
 *   full scope:  "userId:expiryEpochMs:signature"       signs "userId:expiryEpochMs"
 *   stt scope:   "userId:expiryEpochMs:stt:signature"   signs "userId:expiryEpochMs:stt"
 *
 * A full token unlocks every gateway route and is only issued against credits or the
 * free trial. An stt token is issued to Own Account users (who bring their own
 * ChatGPT/Claude/Gemini for answers, so those sessions are not billed): it can only
 * reach speech-to-text. Because the scope is inside the signed payload, it cannot be
 * stripped or swapped without invalidating the signature.
 */

export type GatewayScope = 'full' | 'stt'

export interface VerifiedGatewayToken {
  userId: string
  scope: GatewayScope
}

const SCOPED_TOKENS: ReadonlySet<string> = new Set(['stt'])

/** Routes an stt-scoped token may call. Exact matches only. */
const STT_PATHS: ReadonlySet<string> = new Set(['/gateway/stt', '/gateway/stt-stream'])

export function isPathAllowedForScope(scope: GatewayScope, path: string): boolean {
  if (scope === 'full') return true
  return STT_PATHS.has(path)
}

async function hmacHex(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Constant-time string comparison, to avoid leaking the signature through timing. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Verify a gateway token. Returns the user and scope, or null when the token is
 * malformed, expired, carries an unknown scope, or is not signed with `secret`.
 * Runs entirely in-process (WebCrypto) — no external calls.
 */
export async function verifyGatewayToken(token: string, secret: string): Promise<VerifiedGatewayToken | null> {
  if (!token || !secret) return null
  const parts = token.split(':')

  let userId: string
  let expiryStr: string
  let scope: GatewayScope
  let signature: string
  let signedPayload: string

  if (parts.length === 3) {
    ;[userId, expiryStr, signature] = parts
    scope = 'full'
    signedPayload = `${userId}:${expiryStr}`
  } else if (parts.length === 4) {
    const [u, e, s, sig] = parts
    if (!SCOPED_TOKENS.has(s)) return null
    userId = u
    expiryStr = e
    scope = s as GatewayScope
    signature = sig
    signedPayload = `${u}:${e}:${s}`
  } else {
    return null
  }

  if (!userId) return null

  // Expiry first: a cheap integer comparison before any crypto.
  const expiry = parseInt(expiryStr, 10)
  if (isNaN(expiry) || Date.now() > expiry) return null

  const expected = await hmacHex(signedPayload, secret)
  if (!safeEqual(expected, signature)) return null

  return { userId, scope }
}
