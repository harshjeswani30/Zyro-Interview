process.env.UV_THREADPOOL_SIZE = '16'

import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  dialog,
  screen,
  desktopCapturer,
  session,
  globalShortcut,
  powerSaveBlocker,
  clipboard
} from 'electron'
import { join } from 'path'
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { readFileSync } from 'fs'
// OpenAI and other SDKs removed — all AI calls now route via AI_GATEWAY fetch
// pdf-parse is a CommonJS module with no official types
/* eslint-disable-next-line @typescript-eslint/no-var-requires */
const { PDFParse } = require('pdf-parse')
import { loadSecureSession, storeSecureSession, clearSecureSession } from './secureStorage'
import icon from '../../resources/icon.png?asset'
import { autoUpdater } from 'electron-updater'
import { localVectorDb } from './localVectorDb'
import { semanticEmbedder } from './semanticEmbedder'
import { prepareInterviewStart } from './interviewReadiness'
import { drainSseEvents, extractDelta, stripThinkBlocks, SSE_DONE } from './sseParser'
import { streamOwnAccount, streamOwnAccountVision, resetOwnAccountConversation, type OwnAccountProvider } from './ownAccountExecutor'
import { isOwnAccountProvider } from './ownAccountProvider'
import { isGlmLoggedIn } from './glmAuth'
import { disposeChatGptBridge, probeChatGptSession } from './chatgptBrowserBridge'
import { disposeClaudeBridge } from './claudeBrowserBridge'
import { disposeGeminiBridge, probeGeminiSession } from './geminiBrowserBridge'
import { disposeGlmBridge, probeGlmSession } from './glmBrowserBridge'
import { deviceHeader } from './deviceId'
import {
  createInitialUpdaterState,
  onDownloadProgressState,
  onUpdateAvailableState,
  onUpdateDownloadedState,
  onUpdateErrorState,
  type AppUpdateState
} from './updaterState'
import {
  attachOverlayNonActivatingController,
  type OverlayFocusController
} from './overlayFocusController'

// ── Native Windows Stealth Engine (Ghostly Algorithm via Koffi FFI) ──
const WDA_MONITOR = 1
const WDA_EXCLUDEFROMCAPTURE = 17

let cachedSetWindowDisplayAffinity: ((hwnd: number, affinity: number) => number) | null = null
let koffiAvailable: boolean | null = null

function getSetWindowDisplayAffinity(): ((hwnd: number, affinity: number) => number) | null {
  if (koffiAvailable === false) return null
  if (cachedSetWindowDisplayAffinity) return cachedSetWindowDisplayAffinity
  try {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    cachedSetWindowDisplayAffinity = user32.func(
      'int __stdcall SetWindowDisplayAffinity(intptr hwnd, uint32 dwAffinity)'
    )
    koffiAvailable = true
    return cachedSetWindowDisplayAffinity
  } catch (err) {
    console.warn('[Zyro Stealth Engine] koffi not available:', err)
    koffiAvailable = false
    return null
  }
}

function readHWND(hwndBuffer: Buffer): number {
  if (process.arch === 'x64' || process.arch === 'arm64') {
    return Number(hwndBuffer.readBigUInt64LE(0))
  }
  return hwndBuffer.readUInt32LE(0)
}

const appliedHWnds = new Set<number>()

function nudgeRepaint(win: BrowserWindow): void {
  try {
    if (win.isDestroyed()) return
    const opacity = win.getOpacity()
    win.setOpacity(Math.max(0, opacity - 0.001))
    setTimeout(() => {
      try {
        if (!win.isDestroyed()) win.setOpacity(opacity)
      } catch {
        /* ignore */
      }
    }, 30)
  } catch {
    /* ignore */
  }
}

function setStealthProtection(win: BrowserWindow, enable: boolean): void {
  win.setContentProtection(enable)
  if (process.platform !== 'win32') return

  const SetWindowDisplayAffinity = getSetWindowDisplayAffinity()
  if (!SetWindowDisplayAffinity) return

  try {
    const hwndBuffer = win.getNativeWindowHandle()
    const hwnd = readHWND(hwndBuffer)

    if (enable) {
      // Priority 1: WDA_EXCLUDEFROMCAPTURE (17) — Zero capture by Zoom/Teams/Meet/OBS/Proctoring
      let success = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)
      if (success) {
        appliedHWnds.add(hwnd)
        console.log('[Zyro Stealth Engine] ✅ WDA_EXCLUDEFROMCAPTURE (17) applied')
        setTimeout(() => nudgeRepaint(win), 50)
        return
      }

      // Priority 2: Fallback WDA_MONITOR (1) for older Windows builds
      success = SetWindowDisplayAffinity(hwnd, WDA_MONITOR)
      if (success) {
        appliedHWnds.add(hwnd)
        console.log('[Zyro Stealth Engine] ⚠️ WDA_MONITOR (1) applied')
        setTimeout(() => nudgeRepaint(win), 50)
        return
      }
    } else {
      // WDA_NONE (0) — Allow window capture
      SetWindowDisplayAffinity(hwnd, 0)
      appliedHWnds.delete(hwnd)
      console.log('[Zyro Stealth Engine] 🔓 Screen share protection DISABLED')
      setTimeout(() => nudgeRepaint(win), 50)
    }
  } catch (err) {
    console.warn('[Zyro Stealth Engine] FFI call error:', err)
  }
}

function applyStealthMode(win: BrowserWindow): void {
  setStealthProtection(win, true)
}

// CRITICAL: Ensure we use the proper app data folder even if productName is changed to "Host Process for Windows Tasks"
app.setPath('userData', join(app.getPath('appData'), 'Zyro-Ai'))

// Register safe protocol for deep linking
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('zyroapp', process.execPath, [join(__dirname, '../../')])
  }
} else {
  app.setAsDefaultProtocolClient('zyroapp')
}

autoUpdater.logger = console
autoUpdater.autoDownload = false  // Only download when user explicitly clicks — no surprise downloads
// Disable blockmap differential downloads: NSIS repacks app.asar into one compressed stream,
// so blockmap diffs still range-download ~80% of the installer and any local-vs-CI build mismatch
// or redirect hiccup fails SHA-512 at 100% and restarts a full 0% download over again.
autoUpdater.disableDifferentialDownload = true
autoUpdater.allowPrerelease = false
autoUpdater.channel = 'latest'

let updaterState: AppUpdateState = createInitialUpdaterState()
let downloadInFlight = false
let installPromptOpen = false

function destroyBackgroundWindows(): void {
  disposeChatGptBridge()
  disposeClaudeBridge()
  disposeGeminiBridge()
  disposeGlmBridge()
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.destroy()
    } catch {
      // ignore during shutdown
    }
    overlayWindow = null
  }
}

// Custom fetch helper with a timeout using AbortController
async function fetchWithTimeout(url: string, options: RequestInit & { timeout?: number }): Promise<Response> {
  const { timeout = 15000, ...fetchOptions } = options
  const controller = new AbortController()
  const id = setTimeout(() => controller.abort(), timeout)
  try {
    return await fetch(url, {
      ...fetchOptions,
      signal: controller.signal
    })
  } finally {
    clearTimeout(id)
  }
}

// Retry helper — retries up to `attempts` times with exponential back-off
// Works whether VPN is on or off: uses whatever network route the system provides.
async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 800): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await fn()
      // If result is a Response object, check status
      if (result && typeof (result as any).status === 'number') {
        const res = result as any as Response
        if (!res.ok) {
          const errText = await res.text().catch(() => 'No body')
          console.error(`[AI-Gateway] HTTP ${res.status}: ${errText.substring(0, 200)}`)
          
          // If we hit 429 or 401, wait and retry. Gateway handles its own internal rotation.
          if (res.status === 429 || res.status === 401) {
            throw { status: res.status, message: `Auth/rate-limit error ${res.status}`, body: errText }
          }
          throw { status: res.status, message: `HTTP Error ${res.status}`, body: errText }
        }
      }
      return result
    } catch (err: unknown) {
      lastErr = err
      const error = err as any
      const isNetwork =
        error?.code === 'ECONNRESET' ||
        error?.code === 'ENOTFOUND' ||
        error?.code === 'ETIMEDOUT' ||
        error?.status === 429 ||
        error?.status >= 500 ||
        error?.message?.includes('fetch failed') ||
        error?.message?.includes('network') ||
        error?.name === 'AbortError' ||
        error?.message?.includes('aborted')

      if (!isNetwork || i === attempts - 1) throw err
      const delay = baseDelayMs * Math.pow(2, i)
      console.warn(
        `[AI-Gateway] Attempt ${i + 1} failed (${error.status ?? error.code ?? 'timeout/abort'}), retrying in ${delay} ms…`
      )
      await new Promise((r) => setTimeout(r, delay))
    }
  }
  throw lastErr
}

// AI Gateway — all AI calls route here instead of directly to Groq
const AI_GATEWAY = 'https://ai-gateway.harshjeswani30.workers.dev'

// ─────────────────────────────────────────────
// Module-level Supabase constants & session state
// (shared between handleProtocolUrl and setupIPC)
// ─────────────────────────────────────────────
const SUPABASE_URL = 'https://weqwxoihdfsvjwwcgtat.supabase.co'
const SUPABASE_ANON_KEY =
  'sb_publishable_RzCwEWjxwtqGclqY5SKCdQ_uoikKwsL'
// NOTE: service_role key removed — all privileged operations use Edge Functions

/** Cap on the end-of-interview Drive copy, kept inside the 10s exit budget. */
const DRIVE_SYNC_TIMEOUT_MS = 6000

let supabaseAccessToken: string | null = null
let supabaseUserId: string | null = null
let supabaseRefreshToken: string | null = null

// ── External URL policy (audit H2) ──
// shell.openExternal hands a URL to the OS. Handlers like file://, smb:// and
// search-ms: let a crafted page abuse OS handlers (NTLM leak, malicious search
// scopes), so only https to a fixed set of hosts ever leaves the app.
const EXTERNAL_URL_HOSTS = new Set([
  'www.zyro-ai.in',
  'zyro-ai.in',
  'api.razorpay.com',
  'checkout.razorpay.com',
  'weqwxoihdfsvjwwcgtat.supabase.co'
])

function safeOpenExternal(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || !EXTERNAL_URL_HOSTS.has(parsed.hostname)) {
      console.warn(`[Main] Blocked external URL (scheme/host not allowed): ${parsed.protocol}//${parsed.hostname}`)
      return false
    }
    shell.openExternal(parsed.toString())
    return true
  } catch {
    console.warn('[Main] Blocked malformed external URL')
    return false
  }
}

// ── OAuth state (anti-CSRF for the zyroapp:// deep link) ──
// Generated when a Google login starts, echoed back by the website's callback
// page, and consumed exactly once by handleProtocolUrl. Without it, a crafted
// link carrying an attacker's tokens would silently log the victim into the
// attacker's account (audit H1).
let pendingAuthState: { value: string; expiresAt: number } | null = null
const AUTH_STATE_TTL_MS = 10 * 60 * 1000

function generateAuthState(): string {
  const value = randomBytes(32).toString('hex')
  pendingAuthState = { value, expiresAt: Date.now() + AUTH_STATE_TTL_MS }
  return value
}

/** Single-use: a valid state is consumed on first check, expired or wrong ones fail closed. */
function consumeAuthState(candidate: string | null): boolean {
  if (!candidate || !pendingAuthState) return false
  const expected = pendingAuthState
  pendingAuthState = null
  if (Date.now() > expected.expiresAt) return false
  const a = Buffer.from(candidate)
  const b = Buffer.from(expected.value)
  return a.length === b.length && timingSafeEqual(a, b)
}

// ── Gateway token state ──
// Short-lived HMAC token issued by the Supabase Edge Function.
// Used in every AI gateway request via gatewayHeaders().
// Refreshed automatically when < 10 minutes remain.
let gatewayToken: string | null = null
let gatewayTokenExpiresAt: number = 0

/**
 * Own Account sessions answer through the user's own ChatGPT/Claude/Gemini/GLM, so they
 * are not metered: they request an stt-only gateway token (speech-to-text is the only
 * gateway route they need, and the only one that token can reach), skip the balance
 * check, and skip credit/trial billing at the end. Set at every start-interview; read
 * by end-interview-and-exit, which runs after end-interview has cleared the session.
 */
let gatewayTokenScope: 'full' | 'stt' = 'full'
let ownAccountSessionActive = false

/**
 * Unlimited plan sessions: unmetered for their whole length (even if the plan ends
 * mid-session), and limited to one live session per account (fair use) via the
 * session-lock edge function. The server decides whether the lock is enforced;
 * credit/trial sessions get { enforced: false }.
 */
let unlimitedSessionActive = false
let sessionLockId: string | null = null
let sessionLockHeartbeat: ReturnType<typeof setInterval> | null = null

async function callSessionLock(
  action: 'acquire' | 'heartbeat' | 'release',
  sessionId: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = await ensureFreshSupabaseToken()
  if (!token) throw new Error('Not logged in')
  const res = await fetch(`${SUPABASE_URL}/functions/v1/session-lock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, sessionId })
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { status: res.status, body }
}

/** The in-flight release, so end-interview-and-exit can wait for it before quitting. */
let pendingLockRelease: Promise<unknown> = Promise.resolve()

function stopSessionLock(): void {
  if (sessionLockHeartbeat) clearInterval(sessionLockHeartbeat)
  sessionLockHeartbeat = null
  const id = sessionLockId
  sessionLockId = null
  if (id) {
    pendingLockRelease = callSessionLock('release', id).catch((err) =>
      console.warn('[SessionLock] release failed (the lock goes stale on its own):', err)
    )
  }
}

/**
 * Take the fair-use lock for a Gateway session. Resolves false only when the server
 * says another session holds it; any other failure (network, function not deployed
 * yet) lets the session start — fair use must never block a paying user on an outage.
 */
async function acquireSessionLock(): Promise<boolean> {
  stopSessionLock()
  const id = randomUUID()
  try {
    const { status, body } = await callSessionLock('acquire', id)
    if (status === 409 || body.reason === 'session_in_use') return false
    if (status === 200 && body.acquired && body.enforced) {
      sessionLockId = id
      sessionLockHeartbeat = setInterval(() => {
        callSessionLock('heartbeat', id).catch((err) => console.warn('[SessionLock] heartbeat failed:', err))
      }, 60_000)
    }
  } catch (err) {
    console.warn('[SessionLock] acquire failed, starting without the lock:', err)
  }
  return true
}

function setGatewayTokenScope(scope: 'full' | 'stt'): void {
  if (scope === gatewayTokenScope) return
  gatewayTokenScope = scope
  // A token of the other scope must never be reused across the switch.
  gatewayToken = null
  gatewayTokenExpiresAt = 0
}

function isTokenExpired(token: string | null): boolean {
  if (!token) return true
  try {
    const parts = token.split('.')
    if (parts.length < 2) return true
    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    while (base64.length % 4) {
      base64 += '='
    }
    const payload = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'))
    if (typeof payload.exp !== 'number') return true
    const currentTime = Math.floor(Date.now() / 1000)
    return payload.exp <= currentTime + 60
  } catch {
    return true
  }
}

let refreshPromise: Promise<boolean> | null = null
// Guard: once a refresh token is permanently rejected, stop retrying until user logs in again
let sessionPermanentlyDead = false

// Unrecoverable error codes from Supabase auth
const UNRECOVERABLE_REFRESH_ERRORS = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'invalid_refresh_token',
  'user_not_found',
  'user_banned',
  'session_not_found',
])

function forceLogout(reason: string): void {
  console.warn(`[Supabase] Forcing logout: ${reason}`)
  supabaseAccessToken = null
  supabaseRefreshToken = null
  supabaseUserId = null
  sessionPermanentlyDead = true
  // Clear gateway token too
  gatewayToken = null
  gatewayTokenExpiresAt = 0
  clearSecureSession()
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send('session-expired')
  })
}

/**
 * Fetches a fresh HMAC gateway token from the Supabase Edge Function.
 * The token encodes {userId, expiry} and is signed with the shared HMAC secret.
 * Valid 2h for free/trial users, 6h for paid — avoids per-request Supabase calls.
 */
async function fetchGatewayToken(): Promise<string> {
  const accessToken = await ensureFreshSupabaseToken()
  if (!accessToken) {
    throw new Error('No Supabase token available')
  }
  const requestedScope = gatewayTokenScope
  const res = await fetch(
    `${SUPABASE_URL}/functions/v1/generate-gateway-token`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        apikey: SUPABASE_ANON_KEY,
        // Device-bound free trial: the server grants the trial once per computer.
        ...(await deviceHeader()),
      },
      body: requestedScope === 'stt' ? JSON.stringify({ scope: 'stt' }) : undefined,
    }
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    console.warn('[GatewayToken] Failed to fetch token:', res.status, err)
    if (err?.error === 'own_account_locked') {
      throw new Error('own_account_locked')
    }
    if (err?.error === 'trial_expired') {
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) win.webContents.send('trial-expired')
      })
    }
    throw new Error(`Gateway token request failed (${res.status})`)
  }
  const data = await res.json() as { token?: string; expiresAt?: number; tier?: string }
  if (!data.token || !data.expiresAt) {
    throw new Error('Gateway token response was incomplete')
  }
  // The session switched scope while this request was in flight: hand the token to
  // this caller but do not cache it for the new scope.
  if (requestedScope !== gatewayTokenScope) {
    return data.token
  }
  gatewayToken = data.token
  gatewayTokenExpiresAt = data.expiresAt
  console.log(`[GatewayToken] Token issued (tier: ${data.tier}, expires: ${new Date(gatewayTokenExpiresAt).toISOString()})`)
  return gatewayToken
}

/**
 * Returns the current gateway token, refreshing it if < 1 minute remains.
 * 1 minute threshold (not 10) because free user tokens are tightly scoped
 * to remaining trial time — a 10-minute threshold would cause refresh loops.
 */
let gatewayTokenPromise: Promise<string> | null = null

async function ensureFreshGatewayToken(): Promise<string> {
  const ONE_MINUTE = 60 * 1000
  if (!gatewayToken || Date.now() > gatewayTokenExpiresAt - ONE_MINUTE) {
    if (!gatewayTokenPromise) {
      gatewayTokenPromise = fetchGatewayToken().finally(() => {
        gatewayTokenPromise = null
      })
    }
    return gatewayTokenPromise
  }
  return gatewayToken
}

async function refreshSupabaseSession(): Promise<boolean> {
  // Never retry if session is already dead
  if (sessionPermanentlyDead) {
    console.warn('[Supabase] Session is permanently dead, skipping refresh')
    return false
  }

  if (refreshPromise) {
    return refreshPromise
  }

  refreshPromise = (async () => {
    if (!supabaseRefreshToken) {
      console.warn('[Supabase] No refresh token available to refresh session')
      return false
    }
    console.log('[Supabase] Refreshing session token...')
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ refresh_token: supabaseRefreshToken })
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        console.error('[Supabase] Token refresh failed:', errData)

        // If the error is unrecoverable, force logout immediately (no access token check)
        if (UNRECOVERABLE_REFRESH_ERRORS.has(errData?.error_code)) {
          forceLogout(`Unrecoverable refresh error: ${errData?.error_code}`)
        } else if (errData?.status === 400 || errData?.status === 401) {
          // Generic 400/401 from Supabase auth is also unrecoverable for the refresh
          console.warn('[Supabase] Refresh rejected with non-retryable status, clearing refresh token')
          supabaseRefreshToken = null
          // Don't force full logout — access token might still be valid for a bit
        }
        return false
      }
      const data = await res.json()
      supabaseAccessToken = data.access_token
      supabaseRefreshToken = data.refresh_token
      supabaseUserId = data.user?.id
      sessionPermanentlyDead = false // reset on successful refresh
      storeSecureSession({
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        userId: data.user?.id
      })
      console.log('[Supabase] Session token refreshed successfully')
      return true
    } catch (err) {
      console.error('[Supabase] Failed to refresh session:', err)
      return false
    } finally {
      refreshPromise = null
    }
  })()

  return refreshPromise
}

async function ensureFreshSupabaseToken(): Promise<string | null> {
  // If session is dead, return null immediately — no network call
  if (sessionPermanentlyDead) return null

  if (isTokenExpired(supabaseAccessToken) && supabaseRefreshToken) {
    console.log('[Supabase] Token near expiry or expired, refreshing...')
    await refreshSupabaseSession()
  }
  return supabaseAccessToken
}

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    // Handle deep link from Windows/Linux second instance
    const url = commandLine.pop()
    if (url?.startsWith('zyroapp://')) {
      handleProtocolUrl(url)
    }
  })
}

// Handle macOS deep links
app.on('open-url', (event, url) => {
  event.preventDefault()
  handleProtocolUrl(url)
})

async function handleProtocolUrl(url: string): Promise<void> {
  // Never log the full URL — it carries session tokens.
  if (!url.includes('auth-callback')) {
    console.log('[Main] Received protocol URL (non-auth)')
    return
  }

  // H1: a token-bearing callback is only accepted when it echoes the single-use
  // state we generated when the login started. Crafted links fail closed here.
  const state = extractProtocolParam(url, 'state')
  if (!consumeAuthState(state)) {
    console.warn('[Main] Rejected auth-callback: missing, expired, or mismatched state')
    return
  }

  const accessToken: string | null = extractProtocolParam(url, 'access_token')
  const refreshToken: string | null = extractProtocolParam(url, 'refresh_token')

  if (accessToken) {
    console.log('[Main] OAuth token received (state valid), fetching user from Supabase...')
    // A fresh OAuth login always resets the dead-session guard (forceLogout may
    // have set it for the previous session)
    sessionPermanentlyDead = false
    try {
      // Fetch user info so we can store userId in main process
      const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${accessToken}`
        }
      })
      if (userRes.ok) {
        const userData = await userRes.json()
        const userId = userData.id as string
        console.log('[Main] OAuth user resolved:', userId)
        // Store in module-level vars so supabase-get-profile can use them
        supabaseAccessToken = accessToken
        supabaseRefreshToken = refreshToken
        supabaseUserId = userId
        storeSecureSession({ accessToken, refreshToken, userId })
      } else {
        console.error('[Main] Failed to fetch user from access token, status:', userRes.status)
        // Still store the token — supabase-get-profile resolves the user itself
        supabaseAccessToken = accessToken
        supabaseRefreshToken = refreshToken
      }
    } catch (err) {
      console.error('[Main] Error resolving user from token:', err)
      supabaseAccessToken = accessToken
      supabaseRefreshToken = refreshToken
    }

    // Notify the renderer that login succeeded. No tokens in the payload (audit H4):
    // main already stored the session securely; the renderer pulls the profile via IPC.
    if (mainWindow) {
      safeSend(mainWindow, 'auth-callback-success', {})
    } else {
      console.log('[Main] mainWindow not ready — session stored, will be picked up on login screen')
    }
    // Fetch gateway token immediately after successful auth (fire-and-forget)
    fetchGatewayToken().catch((e) => console.warn('[GatewayToken] Initial fetch failed:', e))
  } else {
    console.warn('[Main] Auth-callback received without access_token')
  }
}

/**
 * Reads a param from a zyroapp:// URL, whether it sits in the query string
 * (`zyroapp://auth-callback?k=v`) or the legacy hash fragment (`…#k=v`).
 */
function extractProtocolParam(url: string, key: string): string | null {
  const queryStart = url.indexOf('?')
  if (queryStart !== -1) {
    const value = new URLSearchParams(url.substring(queryStart + 1)).get(key)
    if (value) return value
  }
  const hashStart = url.indexOf('#')
  if (hashStart !== -1) {
    return new URLSearchParams(url.substring(hashStart + 1)).get(key)
  }
  return null
}

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let overlayFocusController: OverlayFocusController | null = null
let pendingSessionData: unknown = null
let activeResizeInterval: NodeJS.Timeout | null = null
let activeBlockerId: number | null = null
let overlayVisible = true // tracks Ctrl+B stealth toggle state (monitor)
let screenProtectionEnabled = true // tracks Ctrl+N screen share protection toggle state

/** Interview-only global nav keys: [accelerator, overlay channel, payload]. */
const NAV_GLOBAL_SHORTCUTS: ReadonlyArray<readonly [string, string, string]> = [
  ['Ctrl+Up', 'scroll-overlay', 'up'],
  ['Ctrl+Down', 'scroll-overlay', 'down'],
  ['Ctrl+Left', 'history-nav', 'prev'],
  ['Ctrl+Right', 'history-nav', 'next']
]

// Guard helper: only send if the window + webContents are still alive
function safeSend(
  win: BrowserWindow | null | undefined,
  channel: string,
  ...args: unknown[]
): void {
  if (!win || win.isDestroyed()) return
  if (!win.webContents || win.webContents.isDestroyed()) return
  win.webContents.send(channel, ...args)
}

function safeZoom(win: BrowserWindow | null | undefined, level: number): void {
  if (!win || win.isDestroyed()) return
  if (!win.webContents || win.webContents.isDestroyed()) return
  win.webContents.setZoomLevel(level)
}

function protectWindowFromInspection(win: BrowserWindow | null): void {
  if (!win || is.dev) return

  win.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12') {
      event.preventDefault()
    }
    if ((input.control || input.meta) && input.shift && (input.key === 'I' || input.key === 'i')) {
      event.preventDefault()
    }
    if ((input.control || input.meta) && input.shift && (input.key === 'J' || input.key === 'j')) {
      event.preventDefault()
    }
    if ((input.control || input.meta) && (input.key === 'U' || input.key === 'u')) {
      event.preventDefault()
    }
  })

  win.webContents.on('devtools-opened', () => {
    win.webContents.closeDevTools()
  })
}

// ─────────────────────────────────────────────
//  Main "Setup" window
// ─────────────────────────────────────────────
function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 860,
    height: 560,
    minWidth: 860,
    minHeight: 560,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    frame: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0a0b0f',
    title: 'AppService',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true,
      zoomFactor: 1.0
    }
  })

  protectWindowFromInspection(mainWindow)

  // Disable zoom shortcuts in setup window (Ctrl+, Ctrl-, Ctrl0, and variants)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const isZoom =
      (input.control || input.meta) &&
      (input.key === '=' ||
        input.key === '+' ||
        input.key === '-' ||
        input.key === '_' ||
        input.key === '0')
    if (isZoom) event.preventDefault()
  })

  // Disable pinch/wheel zoom completely for this window
  mainWindow.webContents.setVisualZoomLevelLimits(1, 1)

  // Force actual zoom level to 0 on every show just in case it's shared across origin
  mainWindow.on('show', () => {
    safeZoom(mainWindow, 0)
  })

  mainWindow.on('ready-to-show', () => {
    safeZoom(mainWindow, 0)
    mainWindow?.show()
    // Check for updates silently in background (production only)
    if (!is.dev) {
      setTimeout(() => {
        autoUpdater.checkForUpdates().catch((err) => {
          console.warn('[Updater] Startup check failed (no internet?):', err?.message)
        })
      }, 3000) // 3s delay — let app finish painting before checking
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      destroyBackgroundWindows()
    }
  })
  mainWindow.webContents.setWindowOpenHandler((details) => {
    // H2: deny-by-default — only https to allowlisted hosts may reach the OS
    safeOpenExternal(details.url)
    return { action: 'deny' }
  })
  // ── Black-screen recovery ──────────────────────────────────────────────
  // The window is opaque #0a0b0f and the document is transparent until React
  // paints, so anything that stops the renderer from mounting leaves a bare black
  // window with no way back. These handlers reload once (guarded so a load that
  // keeps failing cannot loop) instead of stranding the user on a black screen.
  let recovered = false
  const recoverRenderer = (why: string): void => {
    if (recovered || !mainWindow || mainWindow.isDestroyed()) return
    recovered = true
    console.warn(`[MainWindow] renderer lost (${why}) — reloading once to recover`)
    try {
      mainWindow.webContents.reloadIgnoringCache()
    } catch (err) {
      console.warn('[MainWindow] recovery reload failed:', (err as Error)?.message)
    }
  }
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDesc, _url, isMainFrame) => {
    // -3 is ERR_ABORTED (a superseded/again-issued load), not a real failure.
    if (isMainFrame && errorCode !== -3) recoverRenderer(`did-fail-load ${errorCode} ${errorDesc}`)
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    recoverRenderer(`render-process-gone ${details.reason}`)
  })
  // A successful load is the signal the last recovery worked; re-arm for the future.
  mainWindow.webContents.on('did-finish-load', () => {
    recovered = false
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// ─────────────────────────────────────────────
//  Overlay window  (hidden from screen share)
// ─────────────────────────────────────────────
function createOverlayWindow(): void {
  const { width } = screen.getPrimaryDisplay().workAreaSize
  const defaultOverlayW = 940
  const maxOverlayW = 1040
  const overlayH = 700

  overlayWindow = new BrowserWindow({
    width: defaultOverlayW,
    height: overlayH,
    minWidth: 720, // Responsive minimum width allowing flexible shrinking
    maxWidth: maxOverlayW, // Allow resizing up to 1040px max
    minHeight: 420,
    x: Math.floor((width - defaultOverlayW) / 2),
    y: 12,
    show: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Keep non-focusable so clicking overlay header/deck controls never steals OS focus
    // (window.blur) from the active browser; manual Composer typing enables focus briefly.
    focusable: false,
    resizable: true, // Enable to allow setSize to work reliably
    movable: true,
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false // Prevents Chromium from throttling timers when overlay is out of focus
    }
  })

  protectWindowFromInspection(overlayWindow)
  applyStealthMode(overlayWindow)
  overlayWindow.setAlwaysOnTop(true, 'screen-saver')

  // Subclass WM_MOUSEACTIVATE -> MA_NOACTIVATE on Windows so buttons receive real
  // clicks while focusable=false, and re-assert topmost whenever focus shifts.
  overlayFocusController = attachOverlayNonActivatingController(overlayWindow, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return []
    try {
      return [readHWND(mainWindow.getNativeWindowHandle())]
    } catch {
      return []
    }
  })

  overlayWindow.on('closed', () => {
    overlayWindow = null
    overlayFocusController = null
    if (!mainWindow || mainWindow.isDestroyed()) {
      destroyBackgroundWindows()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    overlayWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#overlay`)
  } else {
    overlayWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay' })
  }
}

// ─────────────────────────────────────────────
//  IPC Handlers
// ─────────────────────────────────────────────
function setupIPC(): void {
  // Intercept getDisplayMedia for loopback audio (fallback)
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        callback({ video: sources[0], audio: 'loopback' })
      })
      .catch(() => callback({}))
  })

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ['media', 'microphone', 'camera', 'display-capture', 'audioCapture']
    callback(allowed.includes(permission))
  })

  // Clipboard write — navigator.clipboard.writeText() silently fails in overlay
  // windows (alwaysOnTop + skipTaskbar lose clipboard permission in Chromium).
  // Route through main process which always has access via Electron's clipboard module.
  ipcMain.handle('write-clipboard', (_event, text: string) => {
    clipboard.writeText(String(text ?? ''))
  })

  // The renderer needs this for the live-STT WebSocket. Every other gateway call is
  // made from here in main, so the URL had no reason to leave this file before.
  ipcMain.handle('get-ai-gateway-url', () => AI_GATEWAY)
  // ── Own-Account Provider Auth (ChatGPT / Claude Web) ────────────────────────
    ipcMain.handle('open-provider-login', async (_event, provider) => {
    const CONFIG: Record<string, { loginUrl: string; domain: string; successUrls: string[] }> = {
      chatgpt: { loginUrl: 'https://chatgpt.com/auth/login', domain: '.chatgpt.com', successUrls: ['https://chatgpt.com/', 'https://chatgpt.com/?'] },
      claude:  { loginUrl: 'https://claude.ai/login',        domain: '.claude.ai',   successUrls: ['https://claude.ai/new', 'https://claude.ai/chats'] },
      gemini:  { loginUrl: 'https://gemini.google.com',      domain: '.google.com',  successUrls: ['https://gemini.google.com/app', 'https://gemini.google.com/u/'] },
      glm:     { loginUrl: 'https://chat.z.ai/',             domain: '.z.ai',        successUrls: ['https://chat.z.ai/', 'https://chat.z.ai/c/'] },
    }
    const cfg = CONFIG[provider]
    if (!cfg) return { connected: false, error: 'Unknown provider' }

    return new Promise((resolve) => {
      const authWin = new BrowserWindow({
        width: 480, height: 680,
        title: provider === 'chatgpt' ? 'Connect ChatGPT Account' : provider === 'claude' ? 'Connect Claude Account' : provider === 'gemini' ? 'Connect Gemini Account' : 'Connect GLM Account',
        webPreferences: { nodeIntegration: false, contextIsolation: true, partition: 'persist:' + provider + '-auth' },
        resizable: false, minimizable: false, maximizable: false, show: true,
        parent: mainWindow ?? undefined, modal: false, autoHideMenuBar: true,
      })
      authWin.loadURL(cfg.loginUrl)

      let poll: NodeJS.Timeout | null = null
      let done = false

      const cleanup = () => { if (poll) clearInterval(poll); poll = null; try { if (!authWin.isDestroyed()) authWin.close() } catch {} }
      const succeed = () => {
        if (done) return; done = true
        cleanup(); resolve({ connected: true })
      }

      authWin.on('closed', () => { if (!done) { done = true; if (poll) clearInterval(poll); resolve({ connected: false, error: 'closed' }) } })

      poll = setInterval(async () => {
        try {
          if (authWin.isDestroyed()) return
          const url = authWin.webContents.getURL()
          // For Gemini, we must check for an actual auth cookie because the unauthenticated 
          if (provider === 'gemini') {
            const cookies = await session.fromPartition('persist:gemini-auth').cookies.get({ domain: '.google.com' })
            if (cookies.some(c => c.name.includes('1PSID'))) succeed()
          } else if (provider === 'chatgpt') {
            const isAuthPage = url.includes('/auth/login') || url.includes('auth.openai.com') || url.includes('auth0.openai.com')
            if (!isAuthPage) {
              const cookies = await session.fromPartition('persist:chatgpt-auth').cookies.get({})
              const hasAuth = cookies.some(c => c.domain?.includes('chatgpt.com') && c.name.includes('next-auth.session-token'))
              if (hasAuth) {
                succeed()
              } else {
                const isUserLoggedIn = await authWin.webContents.executeJavaScript(
                  `!!document.querySelector('#prompt-textarea, [data-testid="profile-button"], [data-testid="user-menu"], nav [data-testid*="user"]')`
                ).catch(() => false)
                if (isUserLoggedIn) succeed()
              }
            }
          } else if (provider === 'claude') {
            const cookies = await session.fromPartition('persist:claude-auth').cookies.get({ domain: 'claude.ai' })
            if (cookies.some(c => c.name.includes('sessionKey'))) succeed()
          } else if (provider === 'glm') {
            // A logged-in Z.ai token carries an `email` claim (+ a short ~1h `exp`);
            // the pre-login guest token does not — confirmed against a live token —
            // so isGlmLoggedIn (cookie OR localStorage) is a reliable signal here.
            const cookies = await session.fromPartition('persist:glm-auth').cookies.get({})
            const lsData: { values: string[] } = await authWin.webContents.executeJavaScript(
              `(() => { try { return { values: Object.keys(localStorage).map(k => localStorage.getItem(k) || '') } } catch(e) { return { values: [] } } })()`
            ).catch(() => ({ values: [] }))
            if (isGlmLoggedIn([...cookies.map(c => c.value), ...lsData.values])) succeed()
          } else if (cfg.successUrls.some(s => url === s || url.startsWith(s + 'c/'))) {
            succeed()
          }
        } catch {}
      }, 1000)
    })
  })

  ipcMain.handle('get-provider-status', async (_event, provider) => {
    const part = 'persist:' + provider + '-auth'
    try {
      if (provider === 'gemini') {
        const cookies = await session.fromPartition(part).cookies.get({ domain: '.google.com' })
        return { connected: cookies.some(c => c.name.includes('1PSID')) }
      } else if (provider === 'chatgpt') {
        const cookies = await session.fromPartition(part).cookies.get({})
        const hasAuth = cookies.some(c => c.domain?.includes('chatgpt.com') && c.name.includes('next-auth.session-token'))
        return { connected: hasAuth }
      } else if (provider === 'claude') {
        const cookies = await session.fromPartition(part).cookies.get({ domain: 'claude.ai' })
        return { connected: cookies.some(c => c.name.includes('sessionKey')) }
      } else if (provider === 'glm') {
        // Cookie-only check here (no window to read localStorage). If Z.ai keeps its
        // token only in localStorage this can under-report on restart — see glmAuth.
        const cookies = await session.fromPartition(part).cookies.get({})
        return { connected: isGlmLoggedIn(cookies.map(c => c.value)) }
      }
      return { connected: false }
    } catch { return { connected: false } }
  })

  ipcMain.handle('disconnect-provider', async (_event, provider) => {
    if (provider === 'chatgpt') disposeChatGptBridge()
    else if (provider === 'claude') disposeClaudeBridge()
    else if (provider === 'gemini') disposeGeminiBridge()
    else if (provider === 'glm') disposeGlmBridge()
    const P: Record<string, string> = { chatgpt: 'persist:chatgpt-auth', claude: 'persist:claude-auth', gemini: 'persist:gemini-auth', glm: 'persist:glm-auth' }
    try { await session.fromPartition(P[provider] || '').clearStorageData() } catch {}
    return { ok: true }
  })

  // Startup liveness validation — confirms each linked account's session actually
  // WORKS (not just that a cookie exists), so a dead session shows red BEFORE the
  // user hits it. Claude = cheap HTTP ping; browser-bridge providers = real page
  // probe (which also pre-warms the hidden answer window).
  ipcMain.handle('validate-provider-sessions', async () => {
    const result: Record<'chatgpt' | 'claude' | 'gemini' | 'glm', 'valid' | 'expired' | 'disconnected'> = {
      chatgpt: 'disconnected', claude: 'disconnected', gemini: 'disconnected', glm: 'disconnected'
    }
    try {
      const cs = session.fromPartition('persist:claude-auth')
      const cookies = await cs.cookies.get({ domain: 'claude.ai' })
      if (cookies.some(c => c.name.includes('sessionKey'))) {
        try {
          const res = await cs.fetch('https://claude.ai/api/organizations', {
            headers: { Accept: 'application/json', Origin: 'https://claude.ai', Referer: 'https://claude.ai/new' },
            credentials: 'include',
          })
          result.claude = res.ok ? 'valid' : 'expired'
        } catch { result.claude = 'expired' }
      }
    } catch {}
    try {
      const cookies = await session.fromPartition('persist:chatgpt-auth').cookies.get({})
      if (cookies.some(c => c.domain?.includes('chatgpt.com') && c.name.includes('next-auth.session-token'))) {
        result.chatgpt = (await probeChatGptSession()) ? 'valid' : 'expired'
      }
    } catch {}
    try {
      const cookies = await session.fromPartition('persist:gemini-auth').cookies.get({ domain: '.google.com' })
      if (cookies.some(c => c.name.includes('1PSID'))) {
        result.gemini = (await probeGeminiSession()) ? 'valid' : 'expired'
      }
    } catch {}
    try {
      const cookies = await session.fromPartition('persist:glm-auth').cookies.get({})
      if (cookies.length > 0) {
        result.glm = (await probeGlmSession()) ? 'valid' : 'expired'
      }
    } catch {}
    return result
  })

  ipcMain.handle('index-local-content', (_event, { source, content }) => {
    return localVectorDb.indexContent(source, content)
  })

  // `sources` (optional) restricts retrieval to those indexed sources — e.g. the
  // résumé + the ACTIVE knowledge base only, so an inactive KB never leaks in.
  ipcMain.handle('search-local-vector-db', (_event, { query, topK, sources }) => {
    return localVectorDb.search(query, topK || 3, Array.isArray(sources) ? sources : undefined)
  })

  ipcMain.handle('clear-local-content', (_event, source: string) => {
    if (typeof source === 'string' && source) localVectorDb.clearSource(source)
  })

  ipcMain.handle('get-session', () => pendingSessionData)
  ipcMain.handle('get-supabase-token', async () => {
    return await ensureFreshSupabaseToken()
  })
  // H4: the renderer gets the short-lived access token only — the refresh token
  // never crosses the IPC boundary, so a compromised renderer can't mint sessions.
  ipcMain.handle('get-supabase-session-data', async () => {
    const token = await ensureFreshSupabaseToken()
    return { accessToken: token }
  })

  // ── Knowledge Base IPC Handlers ──────────────────────────────
  ipcMain.handle('kb-list', async () => {
    return { data: [], error: null }
  })

  ipcMain.handle('kb-save', async (_event, args: { title: string; content: string }) => {
    try {
      localVectorDb.indexContent('kb_' + args.title, args.content)
      return { data: { id: `kb_${Date.now()}`, title: args.title, created_at: new Date().toISOString() }, error: null }
    } catch (err: any) {
      console.error('[KB] Save error:', err)
      return { error: err.message }
    }
  })

  ipcMain.handle('kb-delete', async (_event, kbId: string) => {
    try {
      localVectorDb.clearSource(kbId)
      return { error: null }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('get-screen-size', () => {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize

    return { width, height }
  })

  ipcMain.handle('get-desktop-sources', async () => {
    return await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 }
    })
  })

  ipcMain.handle('get-bounds', () => overlayWindow?.getBounds())

  // Lightweight pre-warm: fetches the gateway token in the background while the user
  // is on the mic/speaker test screen, so the first LLM answer has zero token-fetch delay.
  ipcMain.handle('prewarm-gateway-token', async () => {
    ensureFreshGatewayToken().catch(err =>
      console.warn('[GatewayToken] Pre-warm (mic-test screen) failed:', err)
    )
    return { ok: true }
  })

  // The live STT WebSocket authenticates via `?token=` on the URL (browsers cannot
  // set headers on a WS handshake). The renderer asks for the token right here —
  // it never handles the Supabase session itself.
  ipcMain.handle('get-gateway-token', async () => {
    try {
      return await ensureFreshGatewayToken()
    } catch {
      return null
    }
  })

  // Use module-level Supabase constants & session vars (shared with handleProtocolUrl)
  const savedSession = loadSecureSession()
  if (savedSession?.accessToken && savedSession?.userId) {
    supabaseAccessToken = savedSession.accessToken
    supabaseUserId = savedSession.userId
    supabaseRefreshToken = savedSession.refreshToken || null
    console.log(`[Supabase] Restored session for user: ${supabaseUserId}`)
    if (isTokenExpired(supabaseAccessToken)) {
      console.log('[Supabase] Restored access token is expired, refreshing...')
      refreshSupabaseSession().catch((err) => {
        console.error('[Supabase] Initial session refresh failed:', err)
      })
    } else {
      console.log('[Supabase] Restored access token is still valid. Skipping startup refresh.')
    }
  }

  ipcMain.handle('start-interview', async (_event, sessionData: unknown) => {
    // Fresh interview → fresh own-account chat (the previous interview's Claude/
    // ChatGPT conversation is abandoned; this one opens a brand-new thread).
    resetOwnAccountConversation()
    probeChatGptSession().catch(() => {})
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) throw new Error('Not logged in')

    const isOwnAccountSession = (sessionData as { aiSource?: unknown } | null)?.aiSource === 'own_account'
    ownAccountSessionActive = isOwnAccountSession
    unlimitedSessionActive = false
    stopSessionLock()
    setGatewayTokenScope(isOwnAccountSession ? 'stt' : 'full')

    let sessionDataWithProfile: Record<string, unknown>
    if (isOwnAccountSession) {
      // No balance check: Own Account sessions use no credits and no trial time.
      // The stt-only token IS the gate — the server issues it only while the
      // Own Account unlock is active.
      try {
        await ensureFreshGatewayToken()
      } catch (err) {
        const locked = err instanceof Error && err.message === 'own_account_locked'
        console.warn(`[Main] Blocked own-account start for ${supabaseUserId}:`, err)
        return { allowed: false, reason: locked ? 'own_account_locked' : 'gateway_unavailable' }
      }
      sessionDataWithProfile = { ...(sessionData as Record<string, unknown>) }
    } else {
      const balanceData = await prepareInterviewStart({
        prewarmGatewayToken: ensureFreshGatewayToken,
        checkBalance: async () => {
          const balanceRes = await fetch(`${SUPABASE_URL}/functions/v1/check-balance`, {
            method: 'GET',
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${token}`
            }
          })
          if (!balanceRes.ok) throw new Error('Failed to check balance')
          return balanceRes.json()
        }
      })

      if (!balanceData.allowed) {
        console.warn(`[Main] Blocked start-interview for ${supabaseUserId}: ${balanceData.reason}`)
        return { allowed: false, reason: 'insufficient_balance' }
      }

      // Unlimited plan: unmetered session, one live session per account.
      const unlimitedUntil =
        balanceData.tier === 'unlimited' && typeof balanceData.unlimited_expires_at === 'string'
          ? balanceData.unlimited_expires_at
          : null
      if (unlimitedUntil) {
        if (!(await acquireSessionLock())) {
          console.warn(`[Main] Blocked start-interview for ${supabaseUserId}: Unlimited plan already in use`)
          return { allowed: false, reason: 'session_in_use' }
        }
        unlimitedSessionActive = true
      }

      sessionDataWithProfile = {
        ...(sessionData as Record<string, unknown>),
        trial_seconds_used: balanceData.trial_seconds_used,
        sessions_balance: balanceData.sessions_balance,
        unlimited_expires_at: unlimitedUntil
      }
    }
    pendingSessionData = sessionDataWithProfile

    if (!overlayWindow || overlayWindow.isDestroyed()) {
      createOverlayWindow()
      overlayWindow!.webContents.once('did-finish-load', () => {
        safeSend(overlayWindow, 'init-session', sessionDataWithProfile)
        safeSend(
          overlayWindow,
          'set-auto-answer',
          !!(sessionDataWithProfile as Record<string, unknown>).autoAnswer
        )
        overlayFocusController?.reset()
        applyStealthMode(overlayWindow!)
        if (!overlayWindow!.isDestroyed()) overlayWindow!.showInactive()
      })
    } else {
      const { width } = screen.getPrimaryDisplay().workAreaSize
      // Reset a reused overlay back to the default size (940x700)
      overlayFocusController?.reset()
      overlayWindow.setBounds({
        x: Math.floor((width - 940) / 2),
        y: 12,
        width: 940,
        height: 700
      })
      overlayWindow.reload()
      overlayWindow.webContents.once('did-finish-load', () => {
        safeSend(overlayWindow, 'init-session', sessionDataWithProfile)
        safeSend(
          overlayWindow,
          'set-auto-answer',
          !!(sessionDataWithProfile as Record<string, unknown>).autoAnswer
        )
        overlayFocusController?.reset()
        applyStealthMode(overlayWindow!)
        if (!overlayWindow!.isDestroyed()) overlayWindow!.showInactive()
      })
    }

    // Prevent OS from suspending or throttling CPU while interview is active
    if (activeBlockerId === null) {
      activeBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      console.log('[Main] Power save blocker started, ID:', activeBlockerId)
    }

    // Scroll (Ctrl+Up/Down) and answer history (Ctrl+Left/Right) work globally during
    // the interview. They carry Ctrl on purpose: a global hotkey is swallowed by
    // Windows for every other app, and bare arrows/numpad digits would stop the user
    // moving the cursor or typing numbers in a coding-round editor.
    for (const [accelerator, channel, arg] of NAV_GLOBAL_SHORTCUTS) {
      try {
        globalShortcut.register(accelerator, () => {
          safeSend(overlayWindow, channel, arg)
        })
      } catch (err) {
        console.error(`[Main] Failed to register global shortcut ${accelerator}:`, err)
      }
    }

    // Register Ctrl+B stealth toggle — instantly hides/shows the overlay
    overlayVisible = true
    try {
      globalShortcut.register('Ctrl+B', () => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return
        overlayVisible = !overlayVisible
        if (overlayVisible) {
          overlayWindow.setOpacity(1)
          overlayWindow.setIgnoreMouseEvents(false)
        } else {
          overlayWindow.setOpacity(0)
          overlayWindow.setIgnoreMouseEvents(true, { forward: true })
        }
        safeSend(overlayWindow, 'overlay-toggled', overlayVisible)
        console.log('[Main] Overlay stealth toggle:', overlayVisible ? 'VISIBLE' : 'HIDDEN')
      })
      console.log('[Main] Ctrl+B stealth toggle registered')
    } catch (err) {
      console.error('[Main] Failed to register Ctrl+B stealth shortcut:', err)
    }

    // Register Ctrl+N screen share protection toggle — turns Zoom/Meet invisibility ON/OFF
    screenProtectionEnabled = true
    try {
      globalShortcut.register('Ctrl+N', () => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return
        screenProtectionEnabled = !screenProtectionEnabled
        setStealthProtection(overlayWindow, screenProtectionEnabled)
        safeSend(overlayWindow, 'screen-protection-toggled', screenProtectionEnabled)
        console.log('[Main] Screen share protection toggle:', screenProtectionEnabled ? 'ENABLED (Invisible)' : 'DISABLED (Visible)')
      })
      console.log('[Main] Ctrl+N screen share protection toggle registered')
    } catch (err) {
      console.error('[Main] Failed to register Ctrl+N stealth shortcut:', err)
    }

    // Global header/feed shortcuts (Ctrl+Shift+...) work even while the browser holds OS
    // focus and keep the cursor inside the browser (zero blur, zero mouseleave).
    const headerGlobalShortcuts: Array<[string, string]> = [
      ['Ctrl+Shift+Space', 'toggle-listening'],
      ['Ctrl+Shift+S', 'trigger-screen-scan'],
      ['Ctrl+Shift+A', 'toggle-auto-answer'],
      ['Ctrl+Shift+M', 'toggle-minimize'],
      ['Ctrl+Shift+Backspace', 'clear-transcript']
    ]
    for (const [accelerator, channel] of headerGlobalShortcuts) {
      try {
        globalShortcut.register(accelerator, () => {
          safeSend(overlayWindow, channel)
        })
      } catch (err) {
        console.warn(`[Main] Failed to register global shortcut ${accelerator}:`, err)
      }
    }

    mainWindow?.hide()
    return { allowed: true }
  })

  ipcMain.on('end-interview', () => {
    pendingSessionData = null

    // Interview over → drop the own-account chat so the next one starts fresh, and
    // tear down the hidden ChatGPT/Claude windows (also frees them from blocking quit).
    resetOwnAccountConversation()
    disposeChatGptBridge()
    disposeClaudeBridge()
    disposeGeminiBridge()
    disposeGlmBridge()

    // Clear cached gateway token so the next session fetches a fresh one.
    // Free user tokens now encode remaining trial time — keeping a stale token
    // would mean the next session starts with the wrong (already-used) expiry.
    gatewayToken = null
    gatewayTokenExpiresAt = 0
    // Back to full scope so setup-screen gateway features (e.g. resume refine) work
    // after an Own Account session. ownAccountSessionActive / unlimitedSessionActive
    // are deliberately kept: end-interview-and-exit reads them after this handler.
    setGatewayTokenScope('full')
    // Free the Unlimited fair-use lock so the account can start a session elsewhere.
    stopSessionLock()

    // Release scroll + stealth + header shortcuts
    NAV_GLOBAL_SHORTCUTS.forEach(([accelerator]) => globalShortcut.unregister(accelerator))
    globalShortcut.unregister('Ctrl+B')
    globalShortcut.unregister('Ctrl+N')
    globalShortcut.unregister('Ctrl+Shift+Space')
    globalShortcut.unregister('Ctrl+Shift+S')
    globalShortcut.unregister('Ctrl+Shift+A')
    globalShortcut.unregister('Ctrl+Shift+M')
    globalShortcut.unregister('Ctrl+Shift+Backspace')

    // Reset overlay stealth & focus state so next session starts visible + non-activating + protected
    overlayFocusController?.reset()
    overlayVisible = true
    screenProtectionEnabled = true
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setOpacity(1)
      overlayWindow.setIgnoreMouseEvents(false)
      setStealthProtection(overlayWindow, true)
    }

    // Stop power save blocker when interview ends
    if (activeBlockerId !== null) {
      powerSaveBlocker.stop(activeBlockerId)
      console.log('[Main] Power save blocker stopped, ID:', activeBlockerId)
      activeBlockerId = null
    }

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide()
    }
  })

  ipcMain.on('quit-app', () => {
    app.exit(0)
  })

  ipcMain.handle('supabase-login', async (_e, { email, password }) => {
    // ── Input validation (security: prevent injection & junk data) ──
    if (typeof email !== 'string' || typeof password !== 'string') {
      throw new Error('Invalid input types')
    }
    const cleanEmail = email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
      throw new Error('Invalid email format')
    }
    if (password.length < 6 || password.length > 256) {
      throw new Error('Invalid password length')
    }

    console.log(`[Supabase] Attempting login for: ${cleanEmail}`)
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ email: cleanEmail, password })
    })
    console.log(`[Supabase] Login response status: ${res.status}`)

    if (res.status === 429) {
      throw new Error('Too many login attempts. Please wait a moment and try again.')
    }

    const data = await res.json()
    if (!res.ok) {
      console.error(`[Supabase] Login failed:`, data)
      throw new Error(data.error_description || data.msg || 'Login failed')
    }

    // Validate the response contains expected fields before trusting it
    if (!data.access_token || !data.user?.id) {
      console.error('[Supabase] Login response missing required fields:', Object.keys(data))
      throw new Error('Invalid login response from server')
    }

    console.log(`[Supabase] Login successful for user: ${data.user.id}`)
    // ── CRITICAL: Reset dead-session guard so get-profile works immediately ──
    sessionPermanentlyDead = false
    supabaseAccessToken = data.access_token
    supabaseRefreshToken = data.refresh_token || null
    supabaseUserId = data.user.id
    storeSecureSession({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      userId: data.user.id
    })
    // Return only non-sensitive metadata — never return raw tokens to renderer
    return { userId: data.user.id, email: data.user.email }
  })

  ipcMain.handle('supabase-send-otp', async (_e, { phone }) => {
    console.log(`[Supabase] Sending Phone OTP for: ${phone}`)
    const res = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ phone })
    })
    console.log(`[Supabase] Send OTP response status: ${res.status}`)
    const data = await res.json()
    if (!res.ok) {
      console.error(`[Supabase] Send OTP failed:`, data)
      throw new Error(data.error_description || data.msg || 'Failed to send OTP')
    }
    return data
  })

  ipcMain.handle('supabase-verify-otp', async (_e, { phone, token }) => {
    // ── Input validation ──
    if (typeof phone !== 'string' || typeof token !== 'string') throw new Error('Invalid input types')
    if (!/^\+?[0-9]{8,15}$/.test(phone.trim())) throw new Error('Invalid phone number format')
    if (!/^[0-9]{4,8}$/.test(token.trim())) throw new Error('Invalid OTP format')

    console.log(`[Supabase] Verifying OTP for: ${phone.trim()}`)
    const res = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ type: 'sms', phone: phone.trim(), token: token.trim() })
    })
    console.log(`[Supabase] Verify OTP response status: ${res.status}`)
    if (res.status === 429) throw new Error('Too many attempts. Please wait before retrying.')
    const data = await res.json()
    if (!res.ok) {
      console.error(`[Supabase] Verify OTP failed:`, data)
      throw new Error(data.error_description || data.msg || 'Verification failed')
    }
    if (!data.access_token || !data.user?.id) {
      throw new Error('Invalid OTP verification response')
    }
    console.log(`[Supabase] OTP verification successful for user: ${data.user.id}`)
    // ── CRITICAL: Reset dead-session guard ──
    sessionPermanentlyDead = false
    supabaseAccessToken = data.access_token
    supabaseRefreshToken = data.refresh_token || null
    supabaseUserId = data.user.id
    storeSecureSession({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      userId: data.user.id
    })
    return { userId: data.user.id, email: data.user.email }
  })

  ipcMain.handle('supabase-login-google', async () => {
    // Initiate OAuth directly via Supabase, but redirect back to our React web app
    // so we can show a nice "Success! You can close this tab" screen to avoid a hanging blank tab.
    // H1: the single-use state travels with the redirect and must come back on the
    // zyroapp:// callback — handleProtocolUrl rejects callbacks without it.
    const state = generateAuthState()
    const redirectUri = `https://www.zyro-ai.in/auth/callback?is_desktop=true&state=${state}`
    const authUrl = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectUri)}`

    console.log('[Main] Opening Google login in browser via Supabase directly (state issued)')
    safeOpenExternal(authUrl)
  })

  // H5: the old `supabase-manual-sync` handler was removed. It accepted
  // renderer-supplied tokens, which made it an injection point — and since H4
  // stopped handing tokens to the renderer, it had no legitimate caller left.
  // `supabase-get-profile` now resolves the user itself when the id is missing.

  ipcMain.handle('supabase-logout', async () => {
    if (supabaseAccessToken) {
      // Best-effort server-side logout — ignore errors (token may already be expired)
      fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${supabaseAccessToken}` }
      }).catch(() => { /* ignore */ })
    }
    // ── CRITICAL: Reset dead-session guard so user can log in again without restart ──
    sessionPermanentlyDead = false
    supabaseAccessToken = null
    supabaseRefreshToken = null
    supabaseUserId = null
    clearSecureSession()
    console.log('[Supabase] User logged out, session cleared')
  })

  ipcMain.handle('supabase-get-profile', async () => {
    const token = await ensureFreshSupabaseToken()
    if (!token) {
      console.warn('[Supabase] No access token available for profile fetch')
      return null
    }

    // Deep-link flow can land before the user fetch resolves the id — resolve it
    // from the token itself instead of failing (this replaced the manual-sync path).
    if (!supabaseUserId) {
      try {
        const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
          headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
        })
        if (userRes.ok) {
          supabaseUserId = ((await userRes.json()) as { id?: string }).id ?? null
          console.log('[Supabase] Resolved userId from token during profile fetch:', supabaseUserId)
        }
      } catch (err) {
        console.warn('[Supabase] Could not resolve userId during profile fetch:', err)
      }
      if (!supabaseUserId) {
        console.warn('[Supabase] No session found for profile fetch')
        return null
      }
    }

    // Use Edge Function — identity derived from JWT server-side, no service_role in client
    // x-zyro-device: first sign-in on a computer grants that computer's free trial
    // (or marks it spent if another account already had it) — see deviceId.ts.
    let res = await fetch(`${SUPABASE_URL}/functions/v1/get-profile`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        ...(await deviceHeader())
      }
    })

    // If 401 Unauthorized, token might have been revoked/expired — refresh and retry once
    if (res.status === 401 && supabaseRefreshToken) {
      console.warn('[Supabase] Profile fetch returned 401, refreshing token and retrying...')
      const refreshed = await refreshSupabaseSession()
      if (refreshed && supabaseAccessToken) {
        res = await fetch(`${SUPABASE_URL}/functions/v1/get-profile`, {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${supabaseAccessToken}`,
            ...(await deviceHeader())
          }
        })
      }
    }

    console.log(`[Supabase] Profile fetch status: ${res.status}`)
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      console.error('[Supabase] Profile fetch error:', err)
      return null
    }
    const profile = await res.json()
    console.log(`[Supabase] Profile data:`, profile)
    return profile ?? null
  })

  ipcMain.handle('supabase-deduct-session', async () => {
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) throw new Error('Not logged in')
    // Atomic decrement via Edge Function — eliminates race condition (H3 fix)
    const res = await fetch(`${SUPABASE_URL}/functions/v1/consume-session`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ sessionType: 'regular' })
    })
    if (res.status === 402) throw new Error('No sessions remaining')
    if (!res.ok) throw new Error('Failed to consume session')
    const data = await res.json()
    return { newBalance: data.newBalance }
  })

  ipcMain.handle('supabase-deduct-phone-session', async () => {
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) throw new Error('Not logged in')
    // Atomic decrement via Edge Function — eliminates race condition (H3 fix)
    const res = await fetch(`${SUPABASE_URL}/functions/v1/consume-session`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ sessionType: 'phone' })
    })
    if (res.status === 402) throw new Error('No sessions remaining')
    if (!res.ok) throw new Error('Failed to consume phone session')
    const data = await res.json()
    return { newBalance: data.newBalance }
  })

  ipcMain.handle('supabase-create-razorpay-order', async (_e, { planId }) => {
    if (!supabaseUserId || !supabaseAccessToken) throw new Error('Not logged in')
    const res = await fetch(`${SUPABASE_URL}/functions/v1/razorpay-create-order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${supabaseAccessToken}`
      },
      body: JSON.stringify({
        planId,
        couponCode: null
      })
    })

    if (!res.ok) {
      let msg = `Edge function returned status ${res.status}`
      try {
        const body = await res.json()
        if (body.error) msg = body.error
      } catch (e) {
        try {
          const text = await res.text()
          if (text) msg = text
        } catch (e2) {}
      }
      throw new Error(msg)
    }

    return await res.json()
  })

  ipcMain.handle('supabase-update-trial', async (_e, delta) => {
    console.log(`[Supabase] Bumping trial for ${supabaseUserId}: +${delta}s`)
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) {
      console.warn('[Supabase] No session for trial update')
      return
    }
    // Send a delta (elapsed seconds), not an absolute value — server enforces monotonicity
    const res = await fetch(`${SUPABASE_URL}/functions/v1/update-trial`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ delta: Math.min(60, Math.max(0, Number(delta))) })
    })
    console.log(`[Supabase] Update trial status: ${res.status}`)
    const data = await res.json().catch(() => ({}))
    console.log('[Supabase] Update trial result:', data)
  })

  ipcMain.handle(
    'supabase-log-session',
    async (_e, { durationSeconds, startedAt, sessionType }) => {
      console.log(
        `[Supabase] Logging session for ${supabaseUserId}: ${durationSeconds}s, started: ${startedAt}, type: ${sessionType}`
      )
      if (!supabaseUserId || !supabaseAccessToken) {
        console.warn('[Supabase] No session for session log')
        return null
      }
      const res = await fetch(`${SUPABASE_URL}/rest/v1/session_logs`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${supabaseAccessToken}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          user_id: supabaseUserId,
          duration_seconds: durationSeconds,
          started_at: startedAt,
          ended_at: new Date().toISOString(),
          session_type: sessionType
        })
      })
      console.log(`[Supabase] Log session status: ${res.status}`)
      const data = await res.json()
      console.log('[Supabase] Log session result:', data)
      // The created row's id lets the transcript insert link back to its session.
      return Array.isArray(data) && data[0]?.id ? (data[0].id as string) : null
    }
  )

  /**
   * Persists the live-session Q&A record captured by the overlay.
   * Body lives in saveTranscriptInternal, shared with the exit flow.
   */
  ipcMain.handle('supabase-save-transcript', (_e, payload) => saveTranscriptInternal(payload))

  /**
   * End-of-interview handoff with a hard time budget.
   *
   * The renderer hands over the serialized Q&A record and session metadata and
   * returns; this handler performs every cloud write (trial/credit accounting,
   * session log, transcript + Drive copy) and only then exits the app. This
   * replaces the old renderer-orchestrated sequence whose final `app.exit(0)`
   * could kill in-flight network writes.
   */
  const logSessionReturningId = async (
    durationSeconds: number,
    startedAt: string,
    sessionType: string
  ): Promise<string | null> => {
    if (!supabaseUserId || !supabaseAccessToken) return null
    const token = (await ensureFreshSupabaseToken()) ?? supabaseAccessToken
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/session_logs`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          user_id: supabaseUserId,
          duration_seconds: durationSeconds,
          started_at: startedAt,
          ended_at: new Date().toISOString(),
          session_type: sessionType
        })
      })
      if (!res.ok) return null
      const rows = await res.json()
      return Array.isArray(rows) && rows[0]?.id ? (rows[0].id as string) : null
    } catch {
      return null
    }
  }

  /** Shared body of 'supabase-save-transcript' — used by both the IPC handle and the exit flow. */
  const saveTranscriptInternal = async (args: {
    startedAt: string
    endedAt: string
    durationSeconds: number
    sessionType: string
    sessionId?: string
    qa: { id: string; question: string; answer: string; timestamp: string }[]
  }): Promise<{ ok: boolean; transcriptId?: string }> => {
    if (!supabaseUserId || !supabaseAccessToken) return { ok: false }
    try {
      const token = await ensureFreshSupabaseToken()
      if (!token) return { ok: false }
      const res = await fetch(`${SUPABASE_URL}/rest/v1/session_transcripts`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          user_id: supabaseUserId,
          session_id: args.sessionId ?? null,
          session_type: args.sessionType,
          started_at: args.startedAt,
          ended_at: args.endedAt,
          duration_seconds: args.durationSeconds,
          qa: args.qa
        })
      })
      if (!res.ok) {
        console.error(`[Supabase] Transcript save failed: ${res.status}`)
        return { ok: false }
      }
      const rows = await res.json()
      const transcriptId = Array.isArray(rows) && rows[0]?.id ? (rows[0].id as string) : null
      console.log(`[Supabase] Transcript saved: ${transcriptId} (${args.qa.length} Q&A pairs)`)

      // Best-effort Drive copy. The edge function no-ops for users who are
      // not connected; failures here never affect the DB record.
      //
      // Awaited on purpose: the exit flow calls app.exit(0) as soon as this
      // returns, and a fire-and-forget fetch was killed before it ever left the
      // machine, so live-session records never reached Drive. The overlay is
      // already hidden by then, so the wait is invisible; the timeout keeps it
      // inside end-interview-and-exit's 10s budget.
      if (transcriptId) {
        try {
          const sync = await fetch(`${SUPABASE_URL}/functions/v1/drive-sync-transcript`, {
            method: 'POST',
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ transcriptId }),
            signal: AbortSignal.timeout(DRIVE_SYNC_TIMEOUT_MS)
          })
          if (!sync.ok) console.warn(`[Supabase] Drive sync failed: ${sync.status}`)
        } catch (err) {
          console.warn('[Supabase] Drive sync skipped:', err)
        }
      }
      return { ok: true, transcriptId: transcriptId ?? undefined }
    } catch (err) {
      console.error('[Supabase] Transcript save error:', err)
      return { ok: false }
    }
  }

  /** Trial accounting for free users during the exit flow (delta seconds). */
  const invokeUpdateTrial = async (delta: number): Promise<void> => {
    if (delta <= 0) return
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) return
    await fetch(`${SUPABASE_URL}/functions/v1/update-trial`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ delta: Math.min(60, Math.max(0, delta)) })
    }).catch(() => {})
  }

  /**
   * Credit-hour accounting for premium users during the exit flow. Calls the
   * deduct-credit-hours edge function directly (the standalone IPC handler for
   * this was never registered, so the renderer's invoke path was dead anyway).
   */
  const invokeDeductCreditHours = async (args: {
    durationSeconds: number
    releaseHold?: boolean
  }): Promise<void> => {
    const token = await ensureFreshSupabaseToken()
    if (!supabaseUserId || !token) return
    await fetch(`${SUPABASE_URL}/functions/v1/deduct-credit-hours`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        durationSeconds: args.durationSeconds,
        releaseHold: args.releaseHold ?? false
      })
    }).catch(() => {})
  }

  ipcMain.on('end-interview-and-exit', async (_e, payload) => {
    const {
      elapsed,
      startedAt,
      sessionType,
      premium,
      releaseHold,
      qa
    } = payload as {
      elapsed: number
      startedAt: string
      sessionType: string
      premium: boolean
      releaseHold?: boolean
      qa: { id: string; question: string; answer: string; timestamp: string }[]
    }

    // Everything below runs against a 10s budget so a dead network can never
    // hang the exit — the app must always quit.
    await Promise.race([
      (async () => {
        try {
          if (ownAccountSessionActive || unlimitedSessionActive) {
            // Own Account and Unlimited sessions are not billed: no credits, no trial
            // seconds (deduct-credit-hours also refuses to bill an Unlimited session).
            console.log('[EndInterview] Unmetered session — skipping credit/trial billing')
          } else if (premium) {
            await invokeDeductCreditHours({ durationSeconds: elapsed, releaseHold })
          } else {
            await invokeUpdateTrial(Math.max(0, elapsed))
          }
        } catch (err) {
          console.warn('[EndInterview] billing step failed:', err)
        }
        // end-interview already started releasing the fair-use lock; let it land
        // before the app quits (it goes stale on its own if this is cut short).
        stopSessionLock()
        await pendingLockRelease
        try {
          const sessionId = await logSessionReturningId(elapsed, startedAt, sessionType)
          if (qa.length > 0) {
            await saveTranscriptInternal({
              startedAt,
              endedAt: new Date().toISOString(),
              durationSeconds: elapsed,
              sessionType,
              sessionId: sessionId ?? undefined,
              qa
            })
          }
        } catch (err) {
          console.warn('[EndInterview] logging step failed:', err)
        }
      })(),
      new Promise((resolve) => setTimeout(resolve, 10000))
    ])

    app.exit(0)
  })

  ipcMain.handle('pick-resume', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Select your Resume',
      filters: [{ name: 'Resume', extensions: ['pdf', 'doc', 'docx', 'txt'] }],
      properties: ['openFile']
    })
    if (canceled || filePaths.length === 0) return null
    try {
      const buffer = readFileSync(filePaths[0])
      return {
        path: filePaths[0],
        data: buffer.toString('base64'),
        name: filePaths[0].split(/[\\/]/).pop()
      }
    } catch {
      return null
    }
  })

  ipcMain.handle('parse-pdf', async (_event, base64Data: string) => {
    try {
      const buffer = Buffer.from(base64Data, 'base64')
      const uint8Array = new Uint8Array(buffer)
      const parser = new PDFParse(uint8Array)
      const data = await parser.getText()
      return data.text
    } catch (err) {
      console.error('PDF parsing error:', err)
      return ''
    }
  })

  function gatewayHeaders(extra: Record<string, string> = {}, isMultipart = false): Record<string, string> {
    const headers: Record<string, string> = { ...extra }
    if (!isMultipart) {
      headers['Content-Type'] = 'application/json'
    }
    // Attach the HMAC gateway token so the Worker can authenticate this request.
    // Token may be null in dev mode (Worker runs open when GATEWAY_HMAC_SECRET is unset).
    if (gatewayToken) {
      headers['x-gateway-token'] = gatewayToken
    }
    return headers
  }

  // Only 'auto' asks Whisper to detect the language itself. Everything the user
  // explicitly picked — including `hi` and `en` — is pinned.
  //
  // Leaving `hi` and `en` unpinned was a hallucination source, not a feature:
  // Whisper decides the language from the first ~1s of the clip, so on the short
  // clips this pipeline sends it flips per chunk, and a Hindi clip detected as
  // English is decoded as fluent-but-invented English. Pinning does NOT translate —
  // that is `task=translate`, which we never send.
  function resolveSttLanguage(language?: string): string | null {
    if (!language) return null
    const base = language.split('-')[0].toLowerCase()
    if (!base || base === 'auto') return null
    return base
  }

  // Whisper's `prompt` is not an instruction channel — it is fed to the decoder as
  // *text preceding the audio*, so whatever it contains is something the model tries
  // to continue. It therefore holds a bare domain vocabulary list and nothing else:
  //
  //  - No instructions ("never translate", "write down exactly what is spoken").
  //    Those got transcribed into the output verbatim, which is why
  //    isWhisperPromptHallucination() below had to exist.
  //  - No previous transcript. Conditioning on the last utterance is precisely what
  //    makes Whisper repeat or continue it when the new audio is quiet or short —
  //    the reported "text from previous audio" symptom.
  //  - No Devanagari. A Devanagari prompt biases the decoder towards Hindi output
  //    even when the audio is pure English.
  const STT_VOCABULARY_PROMPT =
    'QA, regression testing, automation, Selenium, API, Jira, Agile, sprint, CI/CD, database, framework, deployment, test case, defect.'

  function buildSttPrompt(language?: string): string {
    const base = resolveSttLanguage(language)
    // The list is English/Hinglish technical vocabulary; sending it on an es/fr/ja
    // session would only bias that session's decoder towards English.
    if (base && base !== 'en' && base !== 'hi') return ''
    return STT_VOCABULARY_PROMPT
  }

  function isWhisperPromptHallucination(text: string): boolean {
    if (!text) return false
    const lower = text.toLowerCase()
    // Safety net for echoes of the STT prompt. The prompt no longer contains
    // instructions, so this should stop firing; the older phrasings are kept because
    // the deployed gateway may still be on the previous prompt for a while.
    // Deliberately narrow and phrase-specific — a broad pattern like
    // /technical interview/ also discards legitimate speech such as
    // "so this is a technical interview for the QA role".
    const hallucinationPatterns = [
      /preserve hindi/i,
      /ignore background/i,
      /do not hallucinate/i,
      /multilingual speech/i,
      /speech detection/i,
      /verbatim in their/i,
      /without translating/i,
      /never translate/i,
      /speakers mix hindi and english/i,
      /write down exactly what is spoken/i,
      /keep technical words in english/i,
      /^interview conversation[.,]/i,
      // Echo of the vocabulary list itself
      /regression testing, automation, selenium/i
    ]
    return hallucinationPatterns.some((pattern) => pattern.test(lower))
  }

  ipcMain.handle(
    'transcribe-audio',
    async (_event, { base64Audio, mimeType, language, systemPrompt, resumeText }) => {
      try {
        // Step 1: Transcribe via gateway STT
        const ext = (mimeType as string)?.includes('wav') ? 'wav'
          : (mimeType as string)?.includes('ogg') ? 'ogg'
          : (mimeType as string)?.includes('mp4') ? 'mp4'
          : (mimeType as string)?.includes('flac') ? 'flac' : 'webm'
        const buffer = Buffer.from(base64Audio, 'base64')
        const formData = new FormData()
        formData.append('file', new Blob([buffer], { type: mimeType }), `recording.${ext}`)
        formData.append('model', 'whisper-large-v3-turbo')
        const sttLanguage = resolveSttLanguage(language)
        if (sttLanguage) {
          formData.append('language', sttLanguage)
        }
        const sttPrompt = buildSttPrompt(language)
        if (sttPrompt) formData.append('prompt', sttPrompt)

        const sttRes = await withRetry(() =>
          fetchWithTimeout(`${AI_GATEWAY}/gateway/stt`, {
            method: 'POST',
            // STT requires the gateway token like every other route (audit C7 —
            // the worker-side exemption is gone).
            headers: gatewayHeaders({}, true),
            body: formData
          })
        )
        const sttData = await sttRes.json() as { text?: string; language?: string }
        // Length only — transcript content is interview-sensitive and must not reach
        // a production log file.
        console.log(`[AI-STT] Received ${sttData.text?.length ?? 0} chars`)
        const transcript = sttData.text || ''
        if (!transcript || isWhisperPromptHallucination(transcript)) {
          return { transcript: '', answer: '' }
        }

        const llmPayload = {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: `TRANSCRIPT: ${transcript}\nRESUME: ${resumeText.substring(0, 3000)}` }
          ],
          temperature: 0.72,
          max_tokens: 1024,
          response_format: { type: 'json_object' }
        }

        // Step 2: Generate answer via gateway LLM
        const llmRes = await withRetry(() => 
          fetchWithTimeout(`${AI_GATEWAY}/gateway/llm`, {
            method: 'POST',
            headers: gatewayHeaders(),
            body: JSON.stringify(llmPayload),
            timeout: 45000
          })
        )
        const llmData = await llmRes.json() as { choices?: { message?: { content?: string } }[] }
        let answer = llmData.choices?.[0]?.message?.content || '{}'

        try { const p = JSON.parse(answer); answer = p.answer || answer } catch { /* use raw */ }
        return { transcript, answer }
      } catch (err: unknown) {
        console.error('[Gateway] transcribe-audio error:', err)
        throw err
      }
    }
  )

  ipcMain.handle(
    'transcribe-only',
    async (_event, { base64Audio, mimeType, language, isPartial }) => {
      try {
        const ext = (mimeType as string)?.includes('wav') ? 'wav'
          : (mimeType as string)?.includes('ogg') ? 'ogg'
          : (mimeType as string)?.includes('mp4') ? 'mp4'
          : (mimeType as string)?.includes('flac') ? 'flac' : 'webm'
        const buffer = Buffer.from(base64Audio, 'base64')
        const formData = new FormData()
        formData.append('file', new Blob([buffer], { type: mimeType }), `recording.${ext}`)
        formData.append('model', 'whisper-large-v3-turbo')
        const sttLanguage = resolveSttLanguage(language)
        if (sttLanguage) {
          formData.append('language', sttLanguage)
        }
        // Fixed-length vocabulary hint, sent whole. It used to be
        // `buildSttPrompt(language, context).slice(-300)`, which both fed Whisper the
        // previous transcript and cut the prompt mid-word, leaving a fragment as the
        // decoder's leading context.
        const prompt = buildSttPrompt(language)
        if (prompt) formData.append('prompt', prompt)

        // Partials feed the live transcript ticker and are superseded ~3x/sec, so a
        // retry/backoff on one of them is wasted work that only adds lag. Finals go
        // to the LLM and keep the full retry path.
        const doFetch = (): Promise<Response> =>
          fetchWithTimeout(`${AI_GATEWAY}/gateway/stt`, {
            method: 'POST',
            // STT requires the gateway token like every other route (audit C7).
            headers: gatewayHeaders({}, true),
            body: formData,
            timeout: isPartial ? 6000 : 15000
          })
        const res = isPartial ? await doFetch() : await withRetry(doFetch)
        if (!res.ok) return { text: '' }
        const data = await res.json() as { text?: string; language?: string }
        const text = data.text || ''
        if (isWhisperPromptHallucination(text)) {
          if (is.dev) console.log('[Main-STT] Discarded Whisper prompt hallucination:', text)
          return { text: '' }
        }
        return { text, language: data.language }
      } catch (err: unknown) {
        // Log dropped partials temporarily for debugging
        console.error('[Gateway] transcribe-only partial error:', err)
        if (isPartial) return { text: '' }
        throw err
      }
    }
  )

  ipcMain.handle(
    'generate-answer',
    async (
      _event,
      { transcript, systemPrompt, temperature, maxTokens, presencePenalty, frequencyPenalty }
    ) => {
      try {
        // Ensure gateway token is fresh before every AI request
        await ensureFreshGatewayToken()
        console.log(`[AI-LLM] Requesting answer... (Tokens: ${maxTokens})`)
        const res = await withRetry(() =>
          fetchWithTimeout(`${AI_GATEWAY}/gateway/llm`, {
            method: 'POST',
            headers: gatewayHeaders(),
            body: JSON.stringify({
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: transcript }
              ],
              temperature: temperature ?? 0.65,
              max_tokens: maxTokens ?? 1024,
              presence_penalty: presencePenalty ?? 0.4,
              frequency_penalty: frequencyPenalty ?? 0.4
            }),
            timeout: 45000
          })
        )
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
        if (res.headers.get('x-finish-reason') === 'length') {
          console.warn('[generate-answer] answer truncated by the token ceiling')
        }
        const content = data.choices?.[0]?.message?.content || ''
        console.log(`[AI-LLM] Answer received (${content.length} chars)`)
        return content || 'No response.'
      } catch (err: unknown) {
        console.error('[Gateway] generate-answer error:', err)
        throw err
      }
    }
  )

  /**
   * Résumé extraction for Setup. Goes to /gateway/resume-refine (Gemini 3.5 Flash-Lite)
   * with the WHOLE résumé text — no client-side trim and no token cap; the model's own
   * output ceiling is the only limit. Live answers are unaffected (still gpt-oss).
   * `unsupported` means the deployed gateway predates this route; the renderer then
   * falls back to the old /gateway/llm path so résumé upload never breaks.
   */
  ipcMain.handle('refine-resume', async (_event, resumeText: string) => {
    try {
      await ensureFreshGatewayToken()
      const res = await withRetry(
        () =>
          fetchWithTimeout(`${AI_GATEWAY}/gateway/resume-refine`, {
            method: 'POST',
            headers: gatewayHeaders(),
            body: JSON.stringify({ resume_text: resumeText }),
            // A long résumé can produce several thousand output tokens.
            timeout: 180000
          }),
        2
      )
      const data = (await res.json()) as { text?: string; truncated?: boolean; provider?: string }
      console.log(
        `[ResumeRefine] provider=${data.provider} in=${resumeText.length} out=${data.text?.length ?? 0} truncated=${!!data.truncated}`
      )
      return { status: 'ok', text: data.text || '', truncated: !!data.truncated, provider: data.provider }
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string }
      if (e?.status === 404) return { status: 'unsupported' }
      console.error('[ResumeRefine] failed:', e?.message || err)
      return { status: 'error', error: String(e?.message || err) }
    }
  })

  const STREAM_FIRST_BYTE_MS = 20000
  const STREAM_IDLE_MS = 12000
  const STREAM_FLUSH_MS = 50

  /** Shared by the streaming text path and the streaming screenshot path. */
  const VISION_USER_PROMPT =
    'Look at this screenshot. Identify ANY interview question visible (coding, MCQ, behavioral, HR, technical). Provide the answer the candidate should say out loud, per system prompt instructions.'

  /**
   * One SSE reader for every streaming gateway route. The text-answer path and the
   * screenshot path differ only in URL and body; everything downstream — <think>
   * stripping, 50ms coalesced flushes, first-byte/idle timeouts and the `answer-chunk`
   * contract — has to behave identically, so it lives here once.
   */
  async function streamGatewayCompletion(
    event: Electron.IpcMainInvokeEvent,
    opts: { requestId: string; path: string; body: unknown; firstByteMs?: number }
  ): Promise<string> {
    const { requestId } = opts
    const send = (payload: Record<string, unknown>): void => {
      if (!event.sender.isDestroyed()) event.sender.send('answer-chunk', { requestId, ...payload })
    }

    const controller = new AbortController()
    let timer = setTimeout(() => controller.abort(), opts.firstByteMs ?? STREAM_FIRST_BYTE_MS)
    const bumpIdle = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), STREAM_IDLE_MS)
    }

    // `raw` is what Groq sent; `visible` is what the user may see. They differ whenever
    // a <think> block is open, which is why only the sanitized text is ever sent.
    let raw = ''
    let lastSent = ''
    let flushTimer: NodeJS.Timeout | null = null

    const flush = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      const visible = stripThinkBlocks(raw)
      if (visible === lastSent) return
      lastSent = visible
      send({ full: visible, done: false })
    }
    const scheduleFlush = (): void => {
      if (!flushTimer) flushTimer = setTimeout(flush, STREAM_FLUSH_MS)
    }
    try {
      await ensureFreshGatewayToken()
      const res = await fetch(`${AI_GATEWAY}${opts.path}`, {
        method: 'POST',
        headers: gatewayHeaders(),
        signal: controller.signal,
        body: JSON.stringify(opts.body)
      })

      if (!res.ok || !res.body) {
        clearTimeout(timer)
        send({ done: true, error: `Gateway ${res.status}`, full: '' })
        return ''
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false

      while (!finished) {
        const { done, value } = await reader.read()
        if (done) break
        bumpIdle()
        buffer += decoder.decode(value, { stream: true })

        const drained = drainSseEvents(buffer)
        buffer = drained.rest

        for (const frame of drained.events) {
          if (frame === SSE_DONE) {
            finished = true
            break
          }
          // extractDelta reads delta.content only — a reasoning delta adds nothing.
          raw += extractDelta(frame)
        }
        scheduleFlush()
      }

      clearTimeout(timer)
      if (flushTimer) clearTimeout(flushTimer)
      const finalVisible = stripThinkBlocks(raw)
      send({ done: true, full: finalVisible })
      return finalVisible
    } catch (e: unknown) {
      clearTimeout(timer)
      if (flushTimer) clearTimeout(flushTimer)
      const err = e as { name?: string; message?: string }
      const aborted = err?.name === 'AbortError'
      const partial = stripThinkBlocks(raw)
      send({ done: true, error: aborted ? 'stream timed out' : String(err?.message || e), full: partial })
      return partial
    }
  }

  ipcMain.handle('generate-answer-stream', async (event, data) => {
    const requestId = data.requestId as string
    const send = (payload: Record<string, unknown>): void => {
      if (!event.sender.isDestroyed()) event.sender.send('answer-chunk', { requestId, ...payload })
    }
    const aiSource = data.aiSource as string | undefined
    const ownProvider = data.ownProvider as OwnAccountProvider | undefined
    // Providers to try, in priority order (renderer sends the connected ones). Old
    // single-provider payloads still work via the ownProvider fallback.
    const ownProviders: OwnAccountProvider[] = Array.isArray(data.ownProviders)
      ? (data.ownProviders as unknown[]).filter(isOwnAccountProvider)
      : (isOwnAccountProvider(ownProvider) ? [ownProvider] : [])
    if (aiSource === 'own_account' && ownProviders.length) {
      console.log(`[OwnAccount] Failover chain: ${ownProviders.join(' -> ')}`)
      let flushTimer: NodeJS.Timeout | null = null
      let lastSent = ''
      const controller = new AbortController()
      const result = await streamOwnAccount({
        providers: ownProviders,
        systemPrompt: data.systemPrompt as string,
        userMessage: data.transcript as string,
        signal: controller.signal,
        onDelta: (text) => {
          if (flushTimer) clearTimeout(flushTimer)
          flushTimer = setTimeout(() => { if (text !== lastSent) { lastSent = text; send({ full: text, done: false }) } }, 50)
        },
      })
      if (flushTimer) clearTimeout(flushTimer)
      if (result.ok && result.text.trim()) {
        console.log(`[OwnAccount] answered via ${result.provider}`)
        send({ done: true, full: result.text })
        return result.text
      }
      send({ done: true, full: '', error: result.error || 'Linked account unavailable' })
      return ''
    }
    return streamGatewayCompletion(event, {
      requestId,
      path: '/gateway/llm',
      body: {
        stream: true,
        model: data.model || 'openai/gpt-oss-120b',
        messages: [{ role: 'system', content: data.systemPrompt }, { role: 'user', content: data.transcript }],
        temperature: data.temperature ?? 0.65,
        max_completion_tokens: data.maxTokens ?? 1024,
        presence_penalty: data.presencePenalty ?? 0.4,
        frequency_penalty: data.frequencyPenalty ?? 0.4
      }
    })
  })


  // Streaming screenshot analysis. Same channel and same requestId contract as the text
  // path, so the renderer reuses onAnswerChunk untouched. The screenshot itself still
  // comes from `capture-screenshot` (stealth micro-blink) in the renderer.
  ipcMain.handle('analyze-screen-stream', async (event, data) => {
    const requestId = data.requestId as string
    const send = (payload: Record<string, unknown>): void => {
      if (!event.sender.isDestroyed()) event.sender.send('answer-chunk', { requestId, ...payload })
    }
    const ownProviders: OwnAccountProvider[] = Array.isArray(data.ownProviders)
      ? (data.ownProviders as unknown[]).filter(isOwnAccountProvider)
      : []
    if (data.aiSource === 'own_account' && ownProviders.length) {
      console.log(`[OwnAccount] Vision failover chain: ${ownProviders.join(' -> ')}`)
      let flushTimer: NodeJS.Timeout | null = null
      let lastSent = ''
      const controller = new AbortController()
      const result = await streamOwnAccountVision({
        providers: ownProviders,
        systemPrompt: (data.systemPrompt as string) + '\n\n' + (data.userPrompt as string || VISION_USER_PROMPT),
        imageDataUrl: data.base64Image as string,
        signal: controller.signal,
        onDelta: (text) => {
          if (flushTimer) clearTimeout(flushTimer)
          flushTimer = setTimeout(() => { if (text !== lastSent) { lastSent = text; send({ full: text, done: false }) } }, 60)
        },
      })
      if (flushTimer) clearTimeout(flushTimer)
      if (result.ok && result.text.trim()) {
        console.log(`[OwnAccount] vision answered via ${result.provider}`)
        send({ done: true, full: result.text })
        return result.text
      }
      send({ done: true, full: '', error: result.error || 'Linked account could not read the screen' })
      return ''
    }
    return streamGatewayCompletion(event, {
      requestId: data.requestId,
      path: '/gateway/vision',
      // Image prefill is heavier than text, so the first token needs more headroom than
      // the 20s text default before the abort fires.
      firstByteMs: 25000,
      body: {
        stream: true,
        max_completion_tokens: data.maxTokens ?? 2048,
        messages: [
          { role: 'system', content: data.systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: data.userPrompt || VISION_USER_PROMPT },
              { type: 'image_url', image_url: { url: data.base64Image } }
            ]
          }
        ]
      }
    })
  })

  ipcMain.handle('analyze-screen', async (_event, { systemPrompt, model: _model }) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1280, height: 720 }
      })
      const primarySource = sources[0]
      if (!primarySource) throw new Error('No screen source found')
      const base64Image = 'data:image/jpeg;base64,' + primarySource.thumbnail.toJPEG(85).toString('base64')

      await ensureFreshGatewayToken()
      const res = await withRetry(() => 
        fetchWithTimeout(`${AI_GATEWAY}/gateway/vision`, {
          method: 'POST',
          headers: gatewayHeaders(),
          body: JSON.stringify({
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Look at this screenshot. Identify ANY interview question visible (coding, MCQ, behavioral, HR, technical). Provide the answer the candidate should say out loud, per system prompt instructions.' },
                  { type: 'image_url', image_url: { url: base64Image } }
                ]
              }
            ],
            max_tokens: 1024
          }),
          timeout: 45000
        })
      )
      const data = await res.json() as { choices?: { message?: { content?: string } }[] }
      return data.choices?.[0]?.message?.content || 'No content found on screen.'
    } catch (err: any) {
      console.error('[Gateway] analyze-screen error:', err)
      throw err
    }
  })

  ipcMain.handle('capture-screenshot', async () => {
    try {
      // ── Ghostly Micro-Blink Stealth Screenshot Protocol ──
      // Temporarily hide overlayWindow from GPU framebuffer before capture
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.setOpacity(0)
      }

      // Wait 120ms for DWM / GPU compositor framebuffer to clear overlay pixels
      await new Promise((resolve) => setTimeout(resolve, 120))

      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1280, height: 720 }
      })

      // Restore overlay visibility immediately after capturing screen
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.setOpacity(1)
        nudgeRepaint(overlayWindow)
      }

      const primarySource = sources[0]
      if (!primarySource) throw new Error('No screen source found')
      const jpegBuffer = primarySource.thumbnail.toJPEG(85)
      return 'data:image/jpeg;base64,' + jpegBuffer.toString('base64')
    } catch (err) {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.setOpacity(1)
      }
      console.error('[Gateway] capture-screenshot error:', err)
      throw err
    }
  })

  ipcMain.handle('query-vision', async (_event, { systemPrompt, base64Image }) => {
    try {
      const res = await withRetry(() =>
        fetchWithTimeout(`${AI_GATEWAY}/gateway/vision`, {
          method: 'POST',
          headers: gatewayHeaders(),
          body: JSON.stringify({
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  // Same constant the streaming path sends, so the buffered fallback can
                  // never drift into asking for a differently-shaped answer.
                  { type: 'text', text: VISION_USER_PROMPT },
                  { type: 'image_url', image_url: { url: base64Image } }
                ]
              }
            ],
            max_tokens: 1024
          }),
          timeout: 45000
        })
      )
      const data = await res.json() as { choices?: { message?: { content?: string } }[] }
      return data.choices?.[0]?.message?.content || 'No response.'
    } catch (err: unknown) {
      console.error('[Gateway] query-vision error:', err)
      throw err
    }
  })

  ipcMain.handle('extract-question-from-image', async (_event, { base64Image }) => {
    try {
      const res = await withRetry(() => 
        fetchWithTimeout(`${AI_GATEWAY}/gateway/vision`, {
          method: 'POST',
          headers: gatewayHeaders(),
          body: JSON.stringify({
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Analyze this screenshot. Identify the primary technical question, coding problem, or multiple-choice question visible on the screen. Extract and output ONLY the raw question text. Do NOT answer the question. If no question is visible, output an empty string.' },
                  { type: 'image_url', image_url: { url: base64Image } }
                ]
              }
            ],
            max_tokens: 256,
            // Extraction, not generation: the gateway's 0.6 answer default would
            // paraphrase the question instead of transcribing it.
            temperature: 0.2
          }),
          timeout: 45000
        })
      )
      const data = await res.json() as { choices?: { message?: { content?: string } }[] }
      return data.choices?.[0]?.message?.content || ''
    } catch (err: unknown) {
      console.error('[Gateway] extract-question-from-image error:', err)
      throw err
    }
  })

  ipcMain.on('set-overlay-position', (_event, { x, y }) => {
    const s = screen.getPrimaryDisplay().workAreaSize
    const size = overlayWindow?.getSize()
    if (!overlayWindow || !size) return
    overlayWindow.setPosition(
      Math.max(0, Math.min(x, s.width - size[0])),
      Math.max(0, Math.min(y, s.height - size[1]))
    )
  })

  ipcMain.on('toggle-screen-protection', (_event, enabled?: boolean) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    screenProtectionEnabled = typeof enabled === 'boolean' ? enabled : !screenProtectionEnabled
    setStealthProtection(overlayWindow, screenProtectionEnabled)
    safeSend(overlayWindow, 'screen-protection-toggled', screenProtectionEnabled)
    console.log('[Main] Manual screen protection toggle:', screenProtectionEnabled ? 'ENABLED' : 'DISABLED')
  })

  ipcMain.on('set-overlay-size', (_event, { width, height }) => {
    overlayWindow?.setSize(width, height)
    overlayWindow?.setAlwaysOnTop(true, 'screen-saver')
  })

  ipcMain.on('set-bounds', (_event, bounds) => {
    overlayWindow?.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    })
  })

  ipcMain.on('set-ignore-mouse', (_event, ignore, options) => {
    overlayWindow?.setIgnoreMouseEvents(ignore, options)
  })

  ipcMain.handle('set-overlay-input-focus', (_event, enabled: boolean) => {
    return overlayFocusController?.setInputFocus(!!enabled) ?? false
  })

  ipcMain.on('toggle-compact', (_event, _minimized: boolean) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  })

  ipcMain.on('set-zoom', (_event, level: number) => {
    overlayWindow?.webContents.setZoomLevel(level)
  })

  ipcMain.handle('resize-main-window', async (_event, { width, height }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return

    if (activeResizeInterval) {
      clearInterval(activeResizeInterval)
      activeResizeInterval = null
    }

    const startBounds = mainWindow.getBounds()
    const startWidth = startBounds.width
    const startHeight = startBounds.height

    // If already at target dimensions, do nothing to prevent fight with user dragging!
    if (Math.abs(startWidth - width) < 2 && Math.abs(startHeight - height) < 2) {
      return
    }

    const deltaWidth = width - startWidth
    const deltaHeight = height - startHeight
    const startTime = Date.now()
    const durationMs = 280

    activeResizeInterval = setInterval(() => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        if (activeResizeInterval) {
          clearInterval(activeResizeInterval)
          activeResizeInterval = null
        }
        return
      }

      const elapsed = Date.now() - startTime
      const progress = Math.min(1, elapsed / durationMs)

      // easeInOutCubic easing
      const ease = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2

      const currentWidth = Math.round(startWidth + deltaWidth * ease)
      const currentHeight = Math.round(startHeight + deltaHeight * ease)

      // Maintain live window origin when resizing
      const liveBounds = mainWindow.getBounds()
      const currentX = Math.round(liveBounds.x + (liveBounds.width - currentWidth) / 2)
      const currentY = Math.round(liveBounds.y + (liveBounds.height - currentHeight) / 2)

      mainWindow.setBounds({
        x: currentX,
        y: currentY,
        width: currentWidth,
        height: currentHeight
      })

      if (progress >= 1) {
        if (activeResizeInterval) {
          clearInterval(activeResizeInterval)
          activeResizeInterval = null
        }
      }
    }, 16)
  })

  ipcMain.on('reload-window', (): void => mainWindow?.reload())
  ipcMain.on('minimize-window', (): void => mainWindow?.minimize())
  ipcMain.on('close-window', (): void => mainWindow?.close())

  async function promptAndInstallUpdate(): Promise<boolean> {
    if (installPromptOpen) return false
    if (updaterState.status !== 'ready') return false
    installPromptOpen = true
    try {
      // H7: quitting and installing is destructive — the renderer can trigger it,
      // so the decision is confirmed by the user in a native dialog, not in page JS.
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
      const versionLabel = updaterState.info?.version ? ` v${updaterState.info.version}` : ''
      const options = {
        type: 'question' as const,
        buttons: ['Install & Relaunch', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update Zyro AI',
        message: `Zyro AI${versionLabel} has been downloaded.`,
        detail: 'The app will close, install the update, and relaunch automatically. Finish anything you are doing first.'
      }
      const { response } = parent
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options)
      if (response !== 0) {
        console.log('[Updater] User deferred the update install')
        return false
      }
      console.log('[Updater] User confirmed install — destroying background windows and installing...')
      destroyBackgroundWindows()
      // isSilent=true, isForceRunAfter=true → relaunches app after install
      autoUpdater.quitAndInstall(true, true)
      return true
    } finally {
      installPromptOpen = false
    }
  }

  ipcMain.handle('install-update', async (): Promise<boolean> => {
    return promptAndInstallUpdate()
  })

  ipcMain.handle('get-update-state', (): AppUpdateState => {
    return { ...updaterState }
  })

  // Manual download trigger (with duplicate/already-ready guard)
  ipcMain.handle('download-update', async (): Promise<{ started: boolean; alreadyReady?: boolean; error?: string }> => {
    if (updaterState.status === 'ready') {
      console.log('[Updater] Update already downloaded and ready — skipping download and prompting install')
      if (updaterState.info) safeSend(mainWindow, 'update-ready', updaterState.info)
      if (!overlayWindow || overlayWindow.isDestroyed()) {
        void promptAndInstallUpdate()
      }
      return { started: false, alreadyReady: true }
    }
    if (downloadInFlight || updaterState.status === 'downloading') {
      console.log('[Updater] Download already in progress — ignoring duplicate trigger')
      return { started: false }
    }
    console.log('[Updater] Manual download triggered')
    downloadInFlight = true
    updaterState = { ...updaterState, status: 'downloading', progress: 0, error: null }
    try {
      await autoUpdater.downloadUpdate()
      return { started: true }
    } catch (err) {
      downloadInFlight = false
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[Updater] Manual download failed:', msg)
      updaterState = onUpdateErrorState(updaterState, msg)
      safeSend(mainWindow, 'update-error', msg)
      return { started: false, error: msg }
    }
  })

  // ── AutoUpdater event pipeline ─────────────────────────────
  autoUpdater.on('checking-for-update', () => {
    console.log('[Updater] Checking for updates...')
  })

  autoUpdater.on('update-available', (info): void => {
    console.log('[Updater] Update available:', info.version)
    const transition = onUpdateAvailableState(updaterState, info as unknown as { version: string; [key: string]: unknown })
    updaterState = transition.state
    if (transition.shouldEmitReadyInstead) {
      safeSend(mainWindow, 'update-ready', info)
    } else if (transition.shouldEmitAvailable) {
      safeSend(mainWindow, 'update-available', info)
    }
  })

  autoUpdater.on('update-not-available', (info) => {
    console.log('[Updater] App is up to date:', info.version)
  })

  autoUpdater.on('download-progress', (progress): void => {
    updaterState = onDownloadProgressState(updaterState, progress.percent)
    console.log(`[Updater] Downloading... ${updaterState.progress}% (${Math.floor(progress.bytesPerSecond / 1024)} KB/s)`)
    safeSend(mainWindow, 'update-progress', progress)
  })

  autoUpdater.on('update-downloaded', (info): void => {
    downloadInFlight = false
    console.log('[Updater] Download complete. Version ready:', info.version)
    updaterState = onUpdateDownloadedState(info as unknown as { version: string; [key: string]: unknown })
    // Notify renderer: shows "Restart" / "Install" button
    safeSend(mainWindow, 'update-ready', info)
    // Surface install dialog right away unless user is actively in a live interview
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      void promptAndInstallUpdate()
    }
  })

  autoUpdater.on('error', (err): void => {
    downloadInFlight = false
    const msg = err?.message || 'Update failed'
    console.error('[Updater] Error:', msg)
    updaterState = onUpdateErrorState(updaterState, msg)
    // Only forward non-trivial errors (skip network timeouts on startup)
    if (!msg.includes('net::ERR_INTERNET_DISCONNECTED') && !msg.includes('ENOTFOUND')) {
      safeSend(mainWindow, 'update-error', msg)
    }
  })

  ipcMain.on('open-external', (_, url) => {
    if (typeof url === 'string') safeOpenExternal(url)
  })
}

// ─────────────────────────────────────────────
//  App lifecycle
// ─────────────────────────────────────────────
app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.security.hp')

  // We'll manage shortcuts manually or selectively to avoid global zoom in setup
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  setupIPC()
  createMainWindow()

  // On-device RAG embeddings: one-time background download (~135 MB) on first run,
  // then load. Delayed so it never competes with startup; until it is ready (or if it
  // fails) the hash search keeps working. Once ready, already-indexed content is
  // embedded in the background.
  semanticEmbedder.onReady(() => void localVectorDb.embedPending())
  const startEmbedder = async (attempt: number): Promise<void> => {
    await semanticEmbedder.start()
    // Offline / interrupted download: retry a few times, resuming the partial file.
    if (!semanticEmbedder.ready && attempt < 5) setTimeout(() => void startEmbedder(attempt + 1), 10 * 60_000)
  }
  setTimeout(() => void startEmbedder(1), 20_000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('before-quit', () => {
  destroyBackgroundWindows()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  destroyBackgroundWindows()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
