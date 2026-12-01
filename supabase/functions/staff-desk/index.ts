// staff-desk — every privileged operation of the support desk app (zyro-support-client).
//
// Before this function the support app read a service-role key from each staff
// machine and ran its queries in the Electron main process, behind IPC handlers that
// checked nothing about the caller: any staffer (or malware on their laptop) held a
// database master key, and the app's "allowed categories" were whatever the renderer
// passed in. Now the app holds only the publishable key and the staff member's own
// session, and this function decides — from the verified JWT and the caller's
// `staff_permissions` row — what they may see and change.
//
// Request:  POST { action, ...params }  with  Authorization: Bearer <staff access token>
// Actions:  get-permissions | list-tickets | get-ticket-messages | send-reply |
//           update-ticket | delete-ticket
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.98.0'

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
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const
const MAX_MESSAGE = 8000

/** Permission flag → ticket category it unlocks. */
const CATEGORY_FLAGS: Record<string, string> = {
  can_access_general: 'general',
  can_access_payment: 'payment',
  can_access_feature_request: 'feature_request'
}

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

type StaffPermissions = Record<string, unknown> & { id: string; staff_id: string | null }

function allowedCategories(perm: StaffPermissions): string[] {
  return Object.entries(CATEGORY_FLAGS)
    .filter(([flag]) => perm[flag] === true)
    .map(([, category]) => category)
}

/**
 * The caller's permission row, by auth id. A row an admin provisioned by email
 * before the staff member's first sign-in is claimed here, but only on an EXACT,
 * confirmed email match (the previous ilike match treated `_`/`%` in an address
 * as wildcards, and an unconfirmed signup could claim a pending staff row).
 */
async function loadPermissions(
  db: SupabaseClient,
  user: { id: string; email?: string; email_confirmed_at?: string | null }
): Promise<StaffPermissions | null> {
  const { data: byId, error } = await db
    .from('staff_permissions')
    .select('*')
    .eq('staff_id', user.id)
    .maybeSingle()
  if (error) throw new HttpError(500, 'Could not load permissions')
  if (byId) return byId as StaffPermissions

  const email = user.email?.trim().toLowerCase()
  if (!email || !user.email_confirmed_at) return null

  const { data: byEmail } = await db
    .from('staff_permissions')
    .select('*')
    .eq('staff_email', email)
    .is('staff_id', null)
    .maybeSingle()
  if (!byEmail) return null

  const { data: claimed } = await db
    .from('staff_permissions')
    .update({ staff_id: user.id, updated_at: new Date().toISOString() })
    .eq('id', (byEmail as StaffPermissions).id)
    .is('staff_id', null)
    .select('*')
    .maybeSingle()
  return (claimed as StaffPermissions | null) ?? null
}

/** The ticket, if it exists and sits in a category this staff member may access. */
async function loadAccessibleTicket(
  db: SupabaseClient,
  ticketId: unknown,
  categories: string[]
): Promise<Record<string, unknown>> {
  if (typeof ticketId !== 'string' || !UUID_RE.test(ticketId)) {
    throw new HttpError(400, 'Invalid ticket id')
  }
  const { data: ticket, error } = await db
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .maybeSingle()
  if (error) throw new HttpError(500, 'Could not load ticket')
  // Same answer for "missing" and "not yours": don't confirm ids across categories.
  if (!ticket || !categories.includes(String(ticket.category))) {
    throw new HttpError(404, 'Ticket not found')
  }
  return ticket
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) throw new HttpError(401, 'Unauthorized')

    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false }
    })

    const { data: { user }, error: authError } = await db.auth.getUser(authHeader.slice(7).trim())
    if (authError || !user) throw new HttpError(401, 'Unauthorized')

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const action = body?.action
    if (typeof action !== 'string') throw new HttpError(400, 'Missing action')

    const perm = await loadPermissions(db, user)

    // Not provisioned (or not yet): the app shows its "ask an admin" state.
    if (action === 'get-permissions') return json({ permissions: perm })
    if (!perm) throw new HttpError(403, 'Staff only')

    const categories = allowedCategories(perm)
    if (categories.length === 0) throw new HttpError(403, 'No support categories assigned')

    const staffEmail = (user.email ?? '').trim().toLowerCase()

    switch (action) {
      case 'list-tickets': {
        // The server decides the categories — whatever the client asks for.
        const { data, error } = await db
          .from('support_tickets')
          .select('*')
          .in('category', categories)
          .order('created_at', { ascending: false })
          .limit(500)
        if (error) throw new HttpError(500, 'Could not load tickets')
        return json({ tickets: data ?? [] })
      }

      case 'get-ticket-messages': {
        const ticket = await loadAccessibleTicket(db, body?.ticketId, categories)
        const { data, error } = await db
          .from('ticket_messages')
          .select('*')
          .eq('ticket_id', ticket.id)
          .order('created_at', { ascending: true })
        if (error) throw new HttpError(500, 'Could not load messages')
        return json({ messages: data ?? [] })
      }

      case 'send-reply': {
        const ticket = await loadAccessibleTicket(db, body?.ticketId, categories)
        const message = typeof body?.message === 'string' ? body.message.trim() : ''
        if (!message || message.length > MAX_MESSAGE) throw new HttpError(400, 'Invalid message')
        assertNotLockedByOther(ticket, staffEmail)

        // Sender identity comes from the verified session, never from the request.
        const { error } = await db.from('ticket_messages').insert({
          ticket_id: ticket.id,
          sender_id: user.id,
          sender_email: staffEmail,
          sender_type: 'staff',
          message
        })
        if (error) throw new HttpError(500, 'Could not send reply')
        return json({ success: true })
      }

      case 'update-ticket': {
        const ticket = await loadAccessibleTicket(db, body?.ticketId, categories)
        assertNotLockedByOther(ticket, staffEmail)

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }

        if (body?.status !== undefined) {
          if (!STATUSES.includes(body.status as (typeof STATUSES)[number])) {
            throw new HttpError(400, 'Invalid status')
          }
          patch.status = body.status
        }

        if (body?.assignedStaffEmail !== undefined) {
          const a = body.assignedStaffEmail
          if (a !== null && (typeof a !== 'string' || !EMAIL_RE.test(a))) {
            throw new HttpError(400, 'Invalid assigned email')
          }
          patch.assigned_staff_email = a === null ? null : a.trim().toLowerCase()
        }

        // "Resolved by" is always the caller; the request can only ask to set or clear it.
        if (body?.resolvedByEmail !== undefined) {
          patch.resolved_by_email = body.resolvedByEmail === null ? null : staffEmail
        }

        const { error } = await db.from('support_tickets').update(patch).eq('id', ticket.id)
        if (error) throw new HttpError(500, 'Could not update ticket')
        return json({ success: true })
      }

      case 'delete-ticket': {
        const ticket = await loadAccessibleTicket(db, body?.ticketId, categories)
        assertNotLockedByOther(ticket, staffEmail)

        const { error: msgErr } = await db.from('ticket_messages').delete().eq('ticket_id', ticket.id)
        if (msgErr) throw new HttpError(500, 'Could not delete ticket messages')
        const { error } = await db.from('support_tickets').delete().eq('id', ticket.id)
        if (error) throw new HttpError(500, 'Could not delete ticket')
        return json({ success: true })
      }

      default:
        throw new HttpError(400, 'Unknown action')
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    console.error('[staff-desk] Unexpected error:', err)
    return json({ error: 'Internal server error' }, 500)
  }
})

/**
 * A ticket another staff member has claimed is read-only for everyone else — the
 * app already enforced this in its UI; now the server does too.
 */
function assertNotLockedByOther(ticket: Record<string, unknown>, staffEmail: string): void {
  const assigned = typeof ticket.assigned_staff_email === 'string'
    ? ticket.assigned_staff_email.trim().toLowerCase()
    : ''
  if (assigned && assigned !== staffEmail) {
    throw new HttpError(409, `Ticket is assigned to ${ticket.assigned_staff_email}`)
  }
}
