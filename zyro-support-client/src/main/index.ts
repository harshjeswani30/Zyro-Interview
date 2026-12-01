import { app, shell, BrowserWindow, ipcMain } from 'electron'
import { join, resolve } from 'path'
import icon from '../../build/icon.png?asset'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { config as dotenvConfig } from 'dotenv'

// Optional public config fallback (SUPABASE_URL, SUPABASE_ANON_KEY) — the build
// normally bakes these in via MAIN_VITE_*. This app reads NO service key: support-
// desk operations run in the staff-desk edge function under the staff member's own
// session, so a staff machine never holds a database master key. Any
// SUPABASE_SERVICE_ROLE_KEY / RAZORPAY_* lines left in an old userData/.env are
// ignored and should be deleted.
const envPath = is.dev
  ? resolve(__dirname, '../../.env')
  : resolve(app.getPath('userData'), '.env')
dotenvConfig({ path: envPath })

/**
 * Only web and mail links leave the app. Ticket text is customer-controlled, and
 * shell.openExternal hands any scheme (file:, ms-msdt:, custom protocol handlers)
 * to the OS.
 */
function safeOpenExternal(url: unknown): void {
  if (typeof url !== 'string') return
  try {
    const { protocol } = new URL(url)
    if (protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:') {
      void shell.openExternal(url)
    } else {
      console.warn('[Main] Blocked openExternal for scheme:', protocol)
    }
  } catch {
    console.warn('[Main] Blocked openExternal for an unparseable URL')
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 960,
    height: 640,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    autoHideMenuBar: true,
    title: 'Zyro Admin Panel',
    icon,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    safeOpenExternal(details.url)
    return { action: 'deny' }
  })

  // The window only ever shows the app itself; links open externally instead.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (is.dev && devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
    safeOpenExternal(url)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Window controls (registered once, not per window).
ipcMain.on('reload-window', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.reload()
})
ipcMain.on('close-window', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close()
})
ipcMain.on('minimize-window', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize()
})
ipcMain.on('open-external', (_event, url) => {
  safeOpenExternal(url)
})

process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled Rejection:', reason)
})

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.zyro.supportclient')
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })
  createWindow()
  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
