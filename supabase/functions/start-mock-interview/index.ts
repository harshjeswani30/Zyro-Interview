// start-mock-interview — the only way to create a mock_interviews row (clients lost
// INSERT on the table in migration 20261201000000_device_trial_and_free_mock.sql).
//
// Paid accounts (active Unlimited, or credits) start mocks as before. A free account
// gets ONE free mock, and not if another account already took a free mock from the
// same network (client IP) in the last 30 days — that stops "new account, new free
// mock" from one machine or connection. The IP comes from CF-Connecting-IP: Supabase
// sits behind Cloudflare, which rejects requests that try to set that header
// themselves (verified 2026-12-01), so a caller cannot fake it. Only a SHA-256 of the
// IP is stored.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.98.0'
import { resolveEntitlement } from '../_shared/entitlement.ts'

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

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

const NETWORK_WINDOW_DAYS = 30

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  })
}

/** The caller's IP as Cloudflare saw it (cannot be set by the caller). */
function clientIp(req: Request): string | null {
  const cf = req.headers.get('cf-connecting-ip')?.trim()
  if (cf) return cf
  // Supabase rewrites X-Forwarded-For; its first entry is the real client.
  const xff = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return xff || null
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function field(v: unknown, max = 200): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false }
    })

    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401)
    const { data: { user }, error: authError } = await db.auth.getUser(authHeader.slice(7).trim())
    if (authError || !user) return json({ error: 'Unauthorized' }, 401)

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    // role / field / difficulty are NOT NULL in mock_interviews.
    const mock = {
      role: field(body.role) ?? 'Software Engineer',
      company: field(body.company),
      field: field(body.field) ?? 'General',
      difficulty: field(body.difficulty, 50) ?? 'medium'
    }

    const { data: profile } = await db
      .from('profiles')
      .select('sessions_balance, held_credits, unlimited_expires_at, byok_expires_at, trial_seconds_used')
      .eq('id', user.id)
      .maybeSingle()
    const ent = resolveEntitlement(profile ?? {})
    const paid = ent.unlimited || ent.effectiveCredits > 0

    let ipHash: string | null = null
    if (!paid) {
      // One free mock per account, ever.
      const { count: previousMocks } = await db
        .from('mock_interviews')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
      const { data: ownClaim } = await db
        .from('free_mock_claims')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle()
      if ((previousMocks ?? 0) > 0 || ownClaim) {
        return json({
          error: 'free_mock_used',
          message: 'You have used your free mock interview. Choose a plan to continue practising.'
        }, 402)
      }

      // …and one per network.
      const ip = clientIp(req)
      if (ip) {
        ipHash = await sha256Hex(`zyro-free-mock-v1:${ip}`)
        const since = new Date(Date.now() - NETWORK_WINDOW_DAYS * 86400_000).toISOString()
        const { data: networkClaim } = await db
          .from('free_mock_claims')
          .select('id')
          .eq('ip_hash', ipHash)
          .neq('user_id', user.id)
          .gte('created_at', since)
          .limit(1)
          .maybeSingle()
        if (networkClaim) {
          return json({
            error: 'free_mock_used',
            reason: 'network',
            message: 'A free mock interview was already used from this network. Choose a plan to continue practising.'
          }, 402)
        }
      } else {
        console.warn('[start-mock-interview] No client IP header; network rule skipped')
      }
    }

    const { data: interview, error: insertError } = await db
      .from('mock_interviews')
      .insert({ ...mock, status: 'in_progress', user_id: user.id })
      .select()
      .single()
    if (insertError || !interview) {
      console.error('[start-mock-interview] insert failed:', insertError?.message)
      return json({ error: 'Could not start the interview' }, 500)
    }

    if (!paid) {
      // UNIQUE(user_id) makes two simultaneous free starts lose one of them.
      const { error: claimError } = await db.from('free_mock_claims').insert({
        user_id: user.id,
        ip_hash: ipHash ?? 'unknown',
        mock_interview_id: interview.id
      })
      if (claimError) {
        await db.from('mock_interviews').delete().eq('id', interview.id)
        return json({
          error: 'free_mock_used',
          message: 'You have used your free mock interview. Choose a plan to continue practising.'
        }, 402)
      }
    }

    return json({ interview, free: !paid })
  } catch (err) {
    console.error('[start-mock-interview] Unexpected error:', err)
    return json({ error: 'Internal server error' }, 500)
  }
})
