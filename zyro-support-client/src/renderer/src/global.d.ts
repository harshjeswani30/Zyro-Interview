export {}

declare global {
  interface Window {
    // Public config only. There is no service key and no privileged IPC in this
    // app: support-desk operations call the staff-desk edge function with the
    // staff member's own session (lib/staffApi.ts). See src/preload/index.d.ts.
    adminEnv: {
      supabaseUrl: string
      supabaseAnonKey: string
    }
    api: {
      reloadWindow: () => void
      closeWindow: () => void
      minimizeWindow: () => void
      openExternal: (url: string) => void
    }
  }

  interface ImportMetaEnv {
    readonly MAIN_VITE_SUPABASE_URL: string
    readonly MAIN_VITE_SUPABASE_ANON_KEY: string
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv
  }
}
