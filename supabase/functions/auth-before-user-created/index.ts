// auth-before-user-created — Supabase Auth "Before User Created" HTTP hook.
//
// Bot protection on SIGN-UP only. Email/password sign-ups must carry a Cloudflare
// Turnstile token (the website's signup form puts it in user_metadata.turnstile_token);
// it is verified with Cloudflare here and the account is not created without a valid
// one. OAuth sign-ups (Google) are allowed — the provider already gates them.
//
// Why a hook and not Supabase's built-in CAPTCHA setting: the built-in one also
// applies to password SIGN-IN, which would lock out the admin panel and support app
// (Electron windows cannot render a Turnstile widget for a configured hostname).
//
// Secrets: TURNSTILE_SECRET_KEY, BEFORE_USER_CREATED_HOOK_SECRET ("v1,whsec_<base64>",
// the same value configured on the hook). Deployed with verify_jwt=false — the hook
// runs before any user JWT exists; requests are authenticated by the Standard Webhooks
// signature instead.

const ALLOWED_HOSTNAMES = ['zyro-ai.in', 'www.zyro-ai.in']
const MAX_CLOCK_SKEW_SECONDS = 5 * 60
const RETRY_WINDOW_MS = 10 * 60 * 1000

// ── Verified-token memo (public.turnstile_verified_tokens, server-only) ─────────
// Supabase Auth retries a slow hook call, but a Turnstile token verifies only once
// with Cloudflare; without this memo the retry was refused as "timeout-or-duplicate"
// and a real sign-up failed. A retry for the SAME e-mail is accepted; the same token
// for another e-mail is not (one solve must not open several accounts).

function serviceKey(): string {
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const key = (JSON.parse(raw) as Record<string, string>)['default']
      if (key) return key
    } catch { /* fall back */ }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
}

function restHeaders(): Record<string, string> {
  const key = serviceKey()
  const h: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  // Legacy JWT keys also go in Authorization; sb_secret_ keys must not.
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`
  return h
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 'same' = verified before for this e-mail (retry), 'other' = used for another e-mail, null = unseen. */
async function priorUse(tokenHash: string, email: string): Promise<'same' | 'other' | null> {
  try {
    const url = `${Deno.env.get('SUPABASE_URL')}/rest/v1/turnstile_verified_tokens?token_hash=eq.${tokenHash}&select=email,verified_at`
    const res = await fetch(url, { headers: restHeaders() })
    if (!res.ok) return null
    const rows = (await res.json()) as { email: string; verified_at: string }[]
    if (!rows.length) return null
    const fresh = Date.now() - new Date(rows[0].verified_at).getTime() < RETRY_WINDOW_MS
    return fresh && rows[0].email === email ? 'same' : 'other'
  } catch (err) {
    console.error('[before-user-created] memo lookup failed:', (err as Error).message)
    return null
  }
}

async function rememberVerified(tokenHash: string, email: string): Promise<void> {
  try {
    await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/turnstile_verified_tokens`, {
      method: 'POST',
      headers: { ...restHeaders(), Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ token_hash: tokenHash, email })
    })
  } catch (err) {
    console.error('[before-user-created] memo write failed:', (err as Error).message)
  }
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

// The rejection travels in the body; the response itself is 200. Supabase Auth turns
// a non-2xx hook response into a generic 500 ("Invalid payload sent to hook") and
// drops the message, while a 200 carrying `error` makes it answer the client with
// error.http_code and error.message (verified live 2026-12-01).
function reject(message: string, httpCode = 400): Response {
  return respond({ error: { http_code: httpCode, message } }, 200)
}

function b64ToBytes(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const buf = new ArrayBuffer(bin.length)
  const view = new Uint8Array(buf)
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i)
  return buf
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Standard Webhooks: base64(HMAC-SHA256(secret, `${id}.${timestamp}.${body}`)). */
async function verifySignature(req: Request, body: string, secret: string): Promise<boolean> {
  const id = req.headers.get('webhook-id')
  const timestamp = req.headers.get('webhook-timestamp')
  const signatures = req.headers.get('webhook-signature')
  if (!id || !timestamp || !signatures) return false

  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > MAX_CLOCK_SKEW_SECONDS) return false

  const key = await crypto.subtle.importKey(
    'raw',
    b64ToBytes(secret.replace(/^v1,whsec_/, '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`))
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)))

  // The header may list several space-separated "v1,<sig>" entries (key rotation).
  return signatures
    .split(' ')
    .map((s) => s.split(',')[1] ?? '')
    .some((sig) => timingSafeEqual(sig, expected))
}

interface HookPayload {
  metadata?: { ip_address?: string }
  user?: {
    email?: string
    is_anonymous?: boolean
    app_metadata?: { provider?: string }
    user_metadata?: Record<string, unknown>
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405)

  const hookSecret = Deno.env.get('BEFORE_USER_CREATED_HOOK_SECRET') ?? ''
  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY') ?? ''
  const body = await req.text()

  if (!hookSecret || !(await verifySignature(req, body, hookSecret))) {
    // Not from Supabase Auth.
    return respond({ error: 'Invalid signature' }, 401)
  }

  let payload: HookPayload
  try {
    payload = JSON.parse(body)
  } catch {
    return reject('Invalid hook payload')
  }

  const user = payload.user ?? {}
  if (user.is_anonymous) return reject('Anonymous sign-ups are not allowed.', 403)

  // OAuth (Google, …): the identity provider has already vetted the account.
  const provider = user.app_metadata?.provider ?? 'email'
  if (provider !== 'email') return respond({})

  const token = typeof user.user_metadata?.turnstile_token === 'string'
    ? (user.user_metadata.turnstile_token as string)
    : ''
  if (!token) {
    return reject('Please complete the security check and try again.')
  }
  if (!turnstileSecret) {
    console.error('[before-user-created] TURNSTILE_SECRET_KEY missing — rejecting email sign-up')
    return reject('Sign-up is temporarily unavailable. Please try again shortly.', 503)
  }

  const email = (user.email ?? '').trim().toLowerCase()
  const tokenHash = await sha256Hex(token)

  // Retry of a sign-up whose token already verified → allow without Cloudflare.
  const prior = await priorUse(tokenHash, email)
  if (prior === 'same') return respond({})
  if (prior === 'other') return reject('Security check already used. Please try again.')

  try {
    const form = new FormData()
    form.append('secret', turnstileSecret)
    form.append('response', token)
    if (payload.metadata?.ip_address) form.append('remoteip', payload.metadata.ip_address)

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form
    })
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`)
    const outcome = (await res.json()) as { success?: boolean; hostname?: string; 'error-codes'?: string[] }

    if (!outcome.success) {
      // A concurrent attempt of this same sign-up may have just verified the token.
      if (outcome['error-codes']?.includes('timeout-or-duplicate') && (await priorUse(tokenHash, email)) === 'same') {
        return respond({})
      }
      console.warn('[before-user-created] Turnstile rejected:', outcome['error-codes'])
      return reject('Security check failed or expired. Please try again.')
    }
    if (outcome.hostname && !ALLOWED_HOSTNAMES.includes(outcome.hostname)) {
      console.warn('[before-user-created] Turnstile token from unexpected host:', outcome.hostname)
      return reject('Security check failed. Please sign up on zyro-ai.in.')
    }
    await rememberVerified(tokenHash, email)
    return respond({})
  } catch (err) {
    // Cloudflare unreachable: fail open so a third-party outage does not stop real
    // sign-ups (email confirmation and rate limits still apply).
    console.error('[before-user-created] siteverify unavailable, allowing sign-up:', (err as Error).message)
    return respond({})
  }
})
