// supabase/functions/generate-gateway-token/index.ts
// Issues a short-lived HMAC-signed gateway token after verifying the user's
// Supabase JWT and checking their subscription/trial status.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { resolveEntitlement } from '../_shared/entitlement.ts'
import { claimTrialDevice, readDeviceHash } from '../_shared/trialDevice.ts'

// New sb_secret_ keys ship as SUPABASE_SECRET_KEYS, a JSON dict keyed by
// name. Fall back to the legacy service_role JWT until it is deactivated.
function serviceRoleKey(): string {
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const key = (JSON.parse(raw) as Record<string, string>)['default']
      if (key) return key
    } catch { /* malformed JSON — fall back to the legacy key */ }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
// Must match GATEWAY_HMAC_SECRET in your Cloudflare Worker secrets
const HMAC_SECRET = Deno.env.get('GATEWAY_HMAC_SECRET')!

const TRIAL_LIMIT_SECONDS = 600 // 10 minutes free trial

// Token validity: dynamic for ALL users (remaining time + 5 min buffer for mic/speaker test)
// 1 credit = 1 hour = 3600 seconds (same rate used by deduct-credit-hours edge function)
const BUFFER_SECONDS       = 5 * 60        // 5 minute buffer for mic/speaker test screen
const SECONDS_PER_CREDIT   = 3600          // 1 credit = 1 hour
const MAX_TOKEN_SECONDS    = 24 * 3600     // Hard cap: never issue a token > 24 hours
const STT_TOKEN_SECONDS    = 2 * 3600      // Own Account (stt-only) tokens; refreshed by the app

async function hmacSign(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

Deno.serve(async (req: Request) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      },
    })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 })
  }

  // 1. Extract user JWT from Authorization header
  const authHeader = req.headers.get('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Missing authorization' }), { status: 401 })
  }
  const userJwt = authHeader.slice(7)

  // 2. Verify JWT by fetching user from Supabase auth.
  // New sb_publishable_ keys ship as SUPABASE_PUBLISHABLE_KEYS, a JSON dict
  // keyed by name. Fall back to the legacy anon JWT until it is deactivated.
  const publishableKey = (() => {
    const raw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')
    if (raw) {
      try {
        const key = (JSON.parse(raw) as Record<string, string>)['default']
        if (key) return key
      } catch { /* fall back to the legacy key */ }
    }
    return Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  })()
  const supabase = createClient(SUPABASE_URL, publishableKey, {
    global: { headers: { Authorization: `Bearer ${userJwt}` } }
  })

  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError || !userData?.user) {
    console.error('Invalid token:', userError)
    return new Response(JSON.stringify({ error: 'Invalid token' }), { status: 401 })
  }

  const userId = userData.user.id

  // 2b. Own Account sessions ask for an stt-only token ({ "scope": "stt" }).
  // Answers come from the user's own ChatGPT/Claude/Gemini, so these sessions use
  // no credits and no trial time — but they are gated on an active Own Account
  // unlock instead, and the token can only reach speech-to-text at the gateway.
  const body = await req.json().catch(() => ({})) as { scope?: unknown }
  if (body?.scope === 'stt') {
    const { data: byokProfile, error: byokError } = await supabase
      .from('profiles')
      .select('byok_expires_at')
      .eq('id', userId)
      .single()

    if (byokError || !byokProfile) {
      console.error(`Profile fetch failed for user ${userId}:`, byokError)
      return new Response(JSON.stringify({ error: 'Profile not found' }), { status: 403 })
    }

    const byokUntil = byokProfile.byok_expires_at ? new Date(byokProfile.byok_expires_at).getTime() : 0
    if (!(byokUntil > Date.now())) {
      return new Response(
        JSON.stringify({ error: 'own_account_locked', message: 'Own Account access is not active.' }),
        { status: 403 }
      )
    }

    // Short-lived; the app refreshes it during a session. Never outlives the unlock
    // by more than the usual buffer.
    const ttlSeconds = Math.min(STT_TOKEN_SECONDS, Math.floor((byokUntil - Date.now()) / 1000) + BUFFER_SECONDS)
    const sttExpiry = Date.now() + ttlSeconds * 1000
    const sttPayload = `${userId}:${sttExpiry}:stt`
    const sttToken = `${sttPayload}:${await hmacSign(sttPayload, HMAC_SECRET)}`

    return new Response(
      JSON.stringify({ token: sttToken, expiresAt: sttExpiry, tier: 'own_account', scope: 'stt', ttlSeconds }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }
    )
  }

  // 3. Desktop app on a device: apply the device-bound trial rule before reading the
  //    trial counter (another account already had the trial on this computer →
  //    this account's trial is marked spent). No header (website / old builds) → no-op.
  const deviceHash = readDeviceHash(req)
  let trialClaim = 'skipped'
  if (deviceHash) {
    const admin = createClient(SUPABASE_URL, serviceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false }
    })
    trialClaim = await claimTrialDevice(admin, userId, deviceHash)
  }

  // 4. Check subscription / trial status
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('trial_seconds_used, sessions_balance, unlimited_expires_at')
    .eq('id', userId)
    .single()

  if (profileError || !profile) {
    console.error(`Profile fetch failed for user ${userId}:`, profileError)
    return new Response(JSON.stringify({ error: 'Profile not found' }), { status: 403 })
  }

  // Unlimited plan first: full token for the whole session cap, independent of how
  // long the plan has left — a session started on the plan may finish after it ends.
  if (resolveEntitlement(profile).unlimited) {
    const ttl = MAX_TOKEN_SECONDS
    const unlimitedExpiry = Date.now() + ttl * 1000
    const unlimitedPayload = `${userId}:${unlimitedExpiry}`
    const unlimitedToken = `${unlimitedPayload}:${await hmacSign(unlimitedPayload, HMAC_SECRET)}`
    return new Response(
      JSON.stringify({ token: unlimitedToken, expiresAt: unlimitedExpiry, tier: 'unlimited', ttlSeconds: ttl }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }
    )
  }

  // Live schema has no subscription_status column (verified 2026-09-12) —
  // paid status is derived from sessions_balance (raw, not minus held credits:
  // a scheduled session spends its own held credit).
  const isPaid = (profile.sessions_balance ?? 0) > 0
  const trialUsed = profile.trial_seconds_used ?? 0
  const trialExpired = !isPaid && trialUsed >= TRIAL_LIMIT_SECONDS

  if (trialExpired) {
    return new Response(
      JSON.stringify(
        trialClaim === 'device_used'
          ? {
              error: 'trial_expired',
              reason: 'device_trial_used',
              message: 'The free trial was already used on this computer. Please choose a plan.'
            }
          : { error: 'trial_expired', message: 'Free trial has ended. Please upgrade.' }
      ),
      { status: 403 }
    )
  }

  // 4. Issue HMAC token: "userId:expiryEpoch:signature"
  // TTL = exact remaining time + 5 min buffer (for mic/speaker test screen), capped at 24h.
  // • Free/trial users: remaining trial seconds (TRIAL_LIMIT - used) + buffer.
  // • Paid users:       sessions_balance credits × 3600 s/credit + buffer.
  // Keeping tokens tightly scoped prevents hoarding long-lived tokens and ensures
  // that if a user ends and restarts a session, the new token reflects updated balance.
  let availableSeconds: number
  if (isPaid) {
    const creditsRemaining = profile.sessions_balance ?? 0
    availableSeconds = creditsRemaining * SECONDS_PER_CREDIT
  } else {
    availableSeconds = Math.max(0, TRIAL_LIMIT_SECONDS - trialUsed)
  }

  const ttlSeconds = Math.min(availableSeconds + BUFFER_SECONDS, MAX_TOKEN_SECONDS)
  const expiry = Date.now() + ttlSeconds * 1000
  const payload = `${userId}:${expiry}`
  const signature = await hmacSign(payload, HMAC_SECRET)
  const token = `${payload}:${signature}`

  return new Response(
    JSON.stringify({
      token,
      expiresAt: expiry,
      tier: isPaid ? 'paid' : 'trial',
      ttlSeconds,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
    }
  )
})
