// supabase/functions/session-lock/index.ts
//
// Fair use for Unlimited plans: one live Gateway session per account at a time,
// so one Unlimited subscription cannot be shared across machines.
//
//   POST { action: 'acquire' | 'heartbeat' | 'release', sessionId: <uuid> }
//
// The app calls `acquire` when a Gateway session starts, `heartbeat` about once a
// minute while it runs, and `release` when it ends. A lock whose heartbeat stops
// (crash, lost network) goes stale after 150 s and can be taken by a new session.
// Credit and trial sessions are metered by time already, so they are not limited:
// `acquire` answers { acquired: true, enforced: false } without taking a lock.
//
// Identity comes from the caller's JWT; the lock RPCs are service-role only.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.98.0'
import { resolveEntitlement } from '../_shared/entitlement.ts'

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
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STALE_SECONDS = 150

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const headers = { ...corsHeaders, 'Content-Type': 'application/json' }
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) return reply({ error: 'Unauthorized' }, 401)

    const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceRoleKey())
    const { data: { user }, error: authError } = await admin.auth.getUser(authHeader.slice(7))
    if (authError || !user) return reply({ error: 'Unauthorized' }, 401)

    const body = await req.json().catch(() => ({})) as { action?: unknown; sessionId?: unknown }
    const action = body.action
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (action !== 'acquire' && action !== 'heartbeat' && action !== 'release') {
      return reply({ error: 'Invalid action' }, 400)
    }
    if (!UUID_RE.test(sessionId)) return reply({ error: 'Invalid sessionId' }, 400)

    if (action === 'acquire') {
      const { data: profile, error: profileError } = await admin
        .from('profiles')
        .select('unlimited_expires_at')
        .eq('id', user.id)
        .single()
      if (profileError || !profile) return reply({ error: 'Profile not found' }, 404)

      if (!resolveEntitlement(profile).unlimited) {
        return reply({ acquired: true, enforced: false })
      }

      const { data, error } = await admin.rpc('acquire_session_lock', {
        p_user_id: user.id,
        p_session_id: sessionId,
        p_stale_seconds: STALE_SECONDS,
      })
      if (error) return reply({ error: error.message }, 500)
      if (!data?.acquired) {
        return reply({
          acquired: false,
          enforced: true,
          reason: 'session_in_use',
          message: 'Your Unlimited plan is already in use in another session. End that session first.',
        }, 409)
      }
      return reply({ acquired: true, enforced: true })
    }

    const fn = action === 'heartbeat' ? 'heartbeat_session_lock' : 'release_session_lock'
    const { data, error } = await admin.rpc(fn, { p_user_id: user.id, p_session_id: sessionId })
    if (error) return reply({ error: error.message }, 500)
    return reply(data ?? {})
  } catch (err) {
    console.error('[session-lock] Error:', err)
    return reply({ error: 'Internal server error' }, 500)
  }
})
