export interface AdminEnv {
  supabaseUrl: string
  supabaseAnonKey: string
}

declare global {
  interface Window {
    // Public config only (URL + publishable key). Support-desk data goes through
    // the staff-desk edge function with the staff member's own session — there is
    // no privileged IPC surface any more.
    adminEnv: AdminEnv
    api: {
      reloadWindow: () => void
      closeWindow: () => void
      minimizeWindow: () => void
      openExternal: (url: string) => void
    }
  }
}
