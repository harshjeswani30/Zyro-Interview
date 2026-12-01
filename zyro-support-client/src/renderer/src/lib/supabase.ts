import { createClient } from '@supabase/supabase-js'

// The support desk holds only the publishable key and the staff member's own
// session. There is no service key anywhere in this app: every privileged
// operation goes to the `staff-desk` / `send-ticket-reply` edge functions, which
// verify this session and the caller's staff_permissions row (see lib/staffApi.ts).
const SUPABASE_URL = import.meta.env.MAIN_VITE_SUPABASE_URL || window.adminEnv?.supabaseUrl
const SUPABASE_ANON_KEY =
  import.meta.env.MAIN_VITE_SUPABASE_ANON_KEY || window.adminEnv?.supabaseAnonKey

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY || '', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  },
  realtime: { params: { eventsPerSecond: 10 } }
})
