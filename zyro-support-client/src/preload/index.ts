import { contextBridge, ipcRenderer } from 'electron'

// The renderer gets public config and window controls — nothing else. Support-desk
// data goes through the staff-desk edge function with the staff member's own
// session (see src/renderer/src/lib/staffApi.ts); this app holds no service key.
contextBridge.exposeInMainWorld('adminEnv', {
  supabaseUrl: process.env.SUPABASE_URL ?? '',
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY ?? ''
})

contextBridge.exposeInMainWorld('api', {
  reloadWindow: () => ipcRenderer.send('reload-window'),
  closeWindow: () => ipcRenderer.send('close-window'),
  minimizeWindow: () => ipcRenderer.send('minimize-window'),
  openExternal: (url: string) => ipcRenderer.send('open-external', url)
})
