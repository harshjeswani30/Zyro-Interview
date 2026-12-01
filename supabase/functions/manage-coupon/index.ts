// manage-coupon — coupon admin for the admin panel's mobile/web build (the Electron
// build uses its own admin-guarded IPC). Brought into the repo 2026-12-01.
//
// The previously deployed version (deployed out of band, verify_jwt=false) checked
// NOTHING about the caller: anyone on the internet could create a 100%-off coupon,
// delete or toggle any coupon, and list coupon transactions. Every action now
// requires a signed-in user whose profiles.is_admin is true (same check as
// send-broadcast), and inputs are validated. Behaviour for a real admin is unchanged.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.98.0'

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CODE_RE = /^[A-Z0-9_-]{3,32}$/

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  })
}

function requireUuid(v: unknown, field: string): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new HttpError(400, `${field} is required`)
  return v
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false }
    })

    // 1. Signed-in admin only.
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) throw new HttpError(401, 'Unauthorized')
    const { data: { user }, error: authError } = await db.auth.getUser(authHeader.slice(7).trim())
    if (authError || !user) throw new HttpError(401, 'Unauthorized')

    const { data: profile, error: profileError } = await db
      .from('profiles')
      .select('is_admin')
      .eq('id', user.id)
      .single()
    if (profileError || profile?.is_admin !== true) {
      throw new HttpError(403, 'Forbidden: admin access required')
    }

    // 2. Action.
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const { action, ...opts } = body ?? {}

    if (action === 'create') {
      const code = String(opts.code ?? '').trim().toUpperCase()
      if (!CODE_RE.test(code)) throw new HttpError(400, 'Code must be 3–32 letters, digits, _ or -')
      if (opts.type !== 'percent' && opts.type !== 'fixed') throw new HttpError(400, 'Invalid type')
      const value = Number(opts.discountValue)
      if (!Number.isFinite(value) || value <= 0 || (opts.type === 'percent' && value > 100)) {
        throw new HttpError(400, 'Invalid discount value')
      }
      const maxUses = opts.maxUses ?? null
      if (maxUses !== null && !(Number.isInteger(maxUses) && (maxUses as number) >= 1)) {
        throw new HttpError(400, 'Invalid max uses')
      }
      const allowedPlans = Array.isArray(opts.allowedPlans)
        ? opts.allowedPlans.filter((p): p is string => typeof p === 'string')
        : []

      const { data, error } = await db
        .from('coupons')
        .insert({
          code,
          type: opts.type,
          discount_value: value,
          max_uses: maxUses,
          expires_at: typeof opts.expiresAt === 'string' ? opts.expiresAt : null,
          description: typeof opts.description === 'string' ? opts.description.slice(0, 500) : null,
          once_per_user: opts.limitPerUser === true,
          allowed_plans: allowedPlans,
          is_active: true,
          used_count: 0
        })
        .select('id')
        .single()
      if (error) throw new HttpError(400, error.message)
      return json({ couponId: data.id, promoId: data.id })
    }

    if (action === 'delete') {
      const rowId = requireUuid(opts.stripeCouponId, 'stripeCouponId')
      const { error } = await db.from('coupons').delete().eq('id', rowId)
      if (error) throw new HttpError(400, error.message)
      return json({ success: true })
    }

    if (action === 'set-active') {
      const rowId = requireUuid(opts.stripePromoId, 'stripePromoId')
      if (typeof opts.active !== 'boolean') throw new HttpError(400, 'active must be true or false')
      const { error } = await db.from('coupons').update({ is_active: opts.active }).eq('id', rowId)
      if (error) throw new HttpError(400, error.message)
      return json({ success: true })
    }

    if (action === 'list-redemptions') {
      const { data, error } = await db
        .from('transactions')
        .select('id, amount, currency, coupon_code, discount_amount, created_at, status, plan_name, razorpay_order_id')
        .eq('status', 'completed')
        .not('coupon_code', 'is', null)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw new HttpError(400, error.message)
      return json(
        (data ?? []).map((tx: Record<string, unknown>) => ({
          id: tx.razorpay_order_id ?? tx.id,
          email: 'N/A',
          name: 'Customer',
          couponCode: tx.coupon_code,
          amountOff: tx.discount_amount ?? 0,
          currency: tx.currency ?? 'inr',
          createdAt: tx.created_at,
          status: tx.status
        }))
      )
    }

    throw new HttpError(400, `Unknown action: ${String(action)}`)
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    console.error('[manage-coupon] Unexpected error:', err)
    return json({ error: 'Internal server error' }, 500)
  }
})
