import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { UserProfile, AnswerChunk } from './index.d'

const api = {
  // ── Supabase Auth ────────────────────────────────────────
  supabaseLogin: (
    email: string,
    password: string
  ): Promise<{ user: { id: string }; accessToken: string }> =>
    ipcRenderer.invoke('supabase-login', { email, password }),
  supabaseLoginGoogle: (): Promise<void> => ipcRenderer.invoke('supabase-login-google'),
  supabaseSendOtp: (phone: string): Promise<any> =>
    ipcRenderer.invoke('supabase-send-otp', { phone }),
  supabaseVerifyOtp: (
    phone: string,
    token: string
  ): Promise<{ user: { id: string }; accessToken: string }> =>
    ipcRenderer.invoke('supabase-verify-otp', { phone, token }),
  supabaseLogout: (): Promise<void> => ipcRenderer.invoke('supabase-logout'),
  supabaseGetProfile: (): Promise<UserProfile | null> => ipcRenderer.invoke('supabase-get-profile'),
  supabaseDeductSession: (): Promise<{ newBalance: number }> =>
    ipcRenderer.invoke('supabase-deduct-session'),
  supabaseDeductPhoneSession: (): Promise<{ newBalance: number }> =>
    ipcRenderer.invoke('supabase-deduct-phone-session'),
  supabaseCreateRazorpayOrder: (planId: string): Promise<any> =>
    ipcRenderer.invoke('supabase-create-razorpay-order', { planId }),
  supabaseUpdateTrial: (seconds: number): Promise<void> =>
    ipcRenderer.invoke('supabase-update-trial', seconds),
  supabaseLogSession: (
    durationSeconds: number,
    startedAt: string,
    sessionType: string
  ): Promise<void> =>
    ipcRenderer.invoke('supabase-log-session', { durationSeconds, startedAt, sessionType }),
  /** Persists the full live-session Q&A record to session_transcripts (DB). */
  supabaseSaveTranscript: (payload: {
    startedAt: string
    endedAt: string
    durationSeconds: number
    sessionType: string
    sessionId?: string
    qa: { id: string; question: string; answer: string; timestamp: string }[]
  }): Promise<{ ok: boolean; transcriptId?: string }> =>
    ipcRenderer.invoke('supabase-save-transcript', payload),
  /**
   * One-shot end-of-interview handoff: the renderer sends the serialized Q&A
   * record plus session metadata, the main process performs ALL cloud writes
   * (credit/trial accounting, session log, transcript) within a time budget
   * and only then exits. Replaces renderer-orchestrated writes + quitApp(),
   * which could kill in-flight network calls with app.exit(0).
   */
  endInterviewAndExit: (payload: {
    elapsed: number
    startedAt: string
    sessionType: string
    premium: boolean
    releaseHold?: boolean
    qa: { id: string; question: string; answer: string; timestamp: string }[]
  }): void => ipcRenderer.send('end-interview-and-exit', payload),
  // ── Credit-Hour Billing ──────────────────────────────────
  supabaseHoldCredit: (): Promise<{ ok: boolean; reason?: string; effective_balance?: number; held_credits?: number }> =>
    ipcRenderer.invoke('supabase-hold-credit'),
  supabaseReleaseHold: (): Promise<void> =>
    ipcRenderer.invoke('supabase-release-hold'),
  supabaseDeductCreditHours: (data: { durationSeconds: number; releaseHold?: boolean }): Promise<{ newBalance: number; creditsDeducted: number; creditsUsedTotal?: number }> =>
    ipcRenderer.invoke('supabase-deduct-credit-hours', data),

  // ── Setup window ─────────────────────────────────────────
  pickResume: (): Promise<{ path: string; data: string; name: string } | null> =>
    ipcRenderer.invoke('pick-resume'),
  parsePdf: (base64Data: string): Promise<string> => ipcRenderer.invoke('parse-pdf', base64Data),
  initGroq: (apiKey: string): void => ipcRenderer.send('init-groq', apiKey),
  transcribeAudio: (data: {
    base64Audio: string
    mimeType: string
    language: string
    model: string
    systemPrompt: string
    resumeText: string
  }): Promise<{ transcript: string; answer: string }> =>
    ipcRenderer.invoke('transcribe-audio', data),
  transcribeOnly: (data: {
    base64Audio: string
    mimeType: string
    language: string
    isPartial?: boolean
  }): Promise<{ text: string; language?: string }> => ipcRenderer.invoke('transcribe-only', data),
  generateAnswer: (data: {
    transcript: string
    model: string
    systemPrompt: string
    temperature?: number
    maxTokens?: number
    presencePenalty?: number
    frequencyPenalty?: number
  }): Promise<string> => ipcRenderer.invoke('generate-answer', data),
  generateAnswerStream: (data: {
    requestId: string
    transcript: string
    model?: string
    systemPrompt: string
    temperature?: number
    maxTokens?: number
    presencePenalty?: number
    frequencyPenalty?: number
    aiSource?: 'gateway' | 'own_account'
    ownProvider?: 'chatgpt' | 'claude' | 'gemini' | 'glm'
    ownProviders?: ('chatgpt' | 'claude' | 'gemini' | 'glm')[]
  }): Promise<string> => ipcRenderer.invoke('generate-answer-stream', data),

  onAnswerChunk: (cb: (payload: AnswerChunk) => void): (() => void) => {
    const listener = (_e: unknown, payload: AnswerChunk): void => cb(payload)
    ipcRenderer.on('answer-chunk', listener)
    return () => ipcRenderer.removeListener('answer-chunk', listener)
  },
  analyzeScreen: (data: { systemPrompt: string }): Promise<string> =>
    ipcRenderer.invoke('analyze-screen', data),
  writeClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke('write-clipboard', text),
  captureScreenshot: (): Promise<string> => ipcRenderer.invoke('capture-screenshot'),
  queryVision: (data: { systemPrompt: string; base64Image: string }): Promise<string> =>
    ipcRenderer.invoke('query-vision', data),
  analyzeScreenStream: (data: {
    requestId: string
    systemPrompt: string
    base64Image: string
    userPrompt?: string
    maxTokens?: number
    aiSource?: 'gateway' | 'own_account'
    ownProviders?: ('chatgpt' | 'claude' | 'gemini' | 'glm')[]
  }): Promise<string> => ipcRenderer.invoke('analyze-screen-stream', data),
  extractQuestionFromImage: (data: { base64Image: string }): Promise<string> =>
    ipcRenderer.invoke('extract-question-from-image', data),
  toggleCompact: (minimized: boolean): void => ipcRenderer.send('toggle-compact', minimized),
  startInterview: (sessionData: unknown): Promise<{ allowed: boolean; reason?: string }> =>
    ipcRenderer.invoke('start-interview', sessionData),
  prewarmGatewayToken: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('prewarm-gateway-token'),
  getGatewayToken: (): Promise<string | null> =>
    ipcRenderer.invoke('get-gateway-token'),
  quitApp: (): void => ipcRenderer.send('quit-app'),
  reloadWindow: (): void => ipcRenderer.send('reload-window'),
  minimizeWindow: (): void => ipcRenderer.send('minimize-window'),
  closeWindow: (): void => ipcRenderer.send('close-window'),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke('install-update'),
  downloadUpdate: (): Promise<{ started: boolean; alreadyReady?: boolean; error?: string }> =>
    ipcRenderer.invoke('download-update'),
  getUpdateState: (): Promise<{
    status: 'idle' | 'available' | 'downloading' | 'ready'
    info: { version: string } | null
    progress: number
    error: string | null
  }> => ipcRenderer.invoke('get-update-state'),
  // ── Overlay window ────────────────────────────────────────
  getSession: (): Promise<unknown> => ipcRenderer.invoke('get-session'),
  getAiGatewayUrl: (): Promise<string> => ipcRenderer.invoke('get-ai-gateway-url'),
  getSupabaseToken: (): Promise<string | null> => ipcRenderer.invoke('get-supabase-token'),
  getSupabaseSessionData: (): Promise<{ accessToken: string | null }> => ipcRenderer.invoke('get-supabase-session-data'),
  // ── Knowledge Base (via main process — always uses valid user token) ───
  kbList: (): Promise<{ data: { id: string; title: string; created_at: string }[] | null; error: string | null }> =>
    ipcRenderer.invoke('kb-list'),
  kbSave: (args: { title: string; content: string }): Promise<{ data: { id: string; title: string; created_at: string } | null; error: string | null }> =>
    ipcRenderer.invoke('kb-save', args),
  kbDelete: (kbId: string): Promise<{ error: string | null }> =>
    ipcRenderer.invoke('kb-delete', kbId),
  indexLocalContent: (source: string, content: string): Promise<number> =>
    ipcRenderer.invoke('index-local-content', { source, content }),
  searchLocalVectorDb: (query: string, topK?: number, sources?: string[]): Promise<string[]> =>
    ipcRenderer.invoke('search-local-vector-db', { query, topK, sources }),
  clearLocalContent: (source: string): Promise<void> => ipcRenderer.invoke('clear-local-content', source),
  refineResume: (
    resumeText: string
  ): Promise<{ status: 'ok' | 'unsupported' | 'error'; text?: string; truncated?: boolean; provider?: string; error?: string }> =>
    ipcRenderer.invoke('refine-resume', resumeText),
  getScreenSize: (): Promise<{ width: number; height: number }> =>
    ipcRenderer.invoke('get-screen-size'),
  getDesktopSources: (): Promise<unknown[]> => ipcRenderer.invoke('get-desktop-sources'),
  endInterview: (): void => ipcRenderer.send('end-interview'),
  setOverlayPosition: (x: number, y: number): void =>
    ipcRenderer.send('set-overlay-position', { x, y }),
  setPosition: (x: number, y: number): void => ipcRenderer.send('set-position', x, y),
  setBounds: (bounds: { x: number; y: number; width: number; height: number }): void =>
    ipcRenderer.send('set-bounds', bounds),
  getBounds: (): Promise<{ x: number; y: number; width: number; height: number }> =>
    ipcRenderer.invoke('get-bounds'),
  setIgnoreMouseEvents: (ignore: boolean, options?: { forward: boolean }): void =>
    ipcRenderer.send('set-ignore-mouse', ignore, options),
  setOverlayInputFocus: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('set-overlay-input-focus', enabled),
  setZoom: (level: number) => ipcRenderer.send('set-zoom', level),
  setOverlaySize: (width: number, height: number) =>
    ipcRenderer.send('set-overlay-size', { width, height }),
  toggleScreenProtection: (enabled?: boolean) =>
    ipcRenderer.send('toggle-screen-protection', enabled),
  openExternal: (url: string) => ipcRenderer.send('open-external', url),
  // ── Own-Account Provider Auth ────────────────────────────────────────────────
  openProviderLogin: (provider) =>
    ipcRenderer.invoke('open-provider-login', provider),
  getProviderStatus: (provider) =>
    ipcRenderer.invoke('get-provider-status', provider),
  disconnectProvider: (provider) =>
    ipcRenderer.invoke('disconnect-provider', provider),
  validateProviderSessions: () =>
    ipcRenderer.invoke('validate-provider-sessions'),
  resizeMainWindow: (width: number, height: number): Promise<void> =>
    ipcRenderer.invoke('resize-main-window', { width, height }),

  // Status events
  onSttReady: (cb: (data: { transcript: string; isFinal: boolean }) => void): void => {
    ipcRenderer.on('stt-ready', (_e, data) => cb(data))
  },
  onSttError: (cb: (data: { message: string }) => void): void => {
    ipcRenderer.on('stt-error', (_e, data) => cb(data))
  },
  onInterviewEnd: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('interview-ended', listener)
    return (): void => {
      ipcRenderer.removeListener('interview-ended', listener)
    }
  },
  onScrollOverlay: (cb: (direction: 'up' | 'down') => void): (() => void) => {
    const listener = (_e: unknown, dir: 'up' | 'down'): void => cb(dir)
    ipcRenderer.on('scroll-overlay', listener)
    return (): void => {
      ipcRenderer.removeListener('scroll-overlay', listener)
    }
  },
  onHistoryNav: (cb: (direction: 'prev' | 'next') => void): (() => void) => {
    const listener = (_e: unknown, dir: 'prev' | 'next'): void => cb(dir)
    ipcRenderer.on('history-nav', listener)
    return (): void => {
      ipcRenderer.removeListener('history-nav', listener)
    }
  },
  onToggleListening: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('toggle-listening', listener)
    return (): void => {
      ipcRenderer.removeListener('toggle-listening', listener)
    }
  },
  onSetAutoAnswer: (cb: (enabled: boolean) => void): (() => void) => {
    const listener = (_e: unknown, enabled: boolean): void => cb(enabled)
    ipcRenderer.on('set-auto-answer', listener)
    return (): void => {
      ipcRenderer.removeListener('set-auto-answer', listener)
    }
  },
  onTriggerScreenScan: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('trigger-screen-scan', listener)
    return (): void => {
      ipcRenderer.removeListener('trigger-screen-scan', listener)
    }
  },
  onToggleAutoAnswer: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('toggle-auto-answer', listener)
    return (): void => {
      ipcRenderer.removeListener('toggle-auto-answer', listener)
    }
  },
  onToggleMinimize: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('toggle-minimize', listener)
    return (): void => {
      ipcRenderer.removeListener('toggle-minimize', listener)
    }
  },
  onClearTranscript: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('clear-transcript', listener)
    return (): void => {
      ipcRenderer.removeListener('clear-transcript', listener)
    }
  },
  onInitSession: (cb: (data: unknown) => void): (() => void) => {
    const listener = (_e: unknown, data: unknown): void => cb(data)
    ipcRenderer.on('init-session', listener)
    return (): void => {
      ipcRenderer.removeListener('init-session', listener)
    }
  },
  onSessionExpired: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('session-expired', listener)
    return (): void => {
      ipcRenderer.removeListener('session-expired', listener)
    }
  },
  // Auto-updater status events
  onUpdateAvailable: (cb: (info: unknown) => void): (() => void) => {
    const listener = (_e: unknown, info: unknown): void => cb(info)
    ipcRenderer.on('update-available', listener)
    return (): void => {
      ipcRenderer.removeListener('update-available', listener)
    }
  },
  onUpdateProgress: (cb: (progress: unknown) => void): (() => void) => {
    const listener = (_e: unknown, progress: unknown): void => cb(progress)
    ipcRenderer.on('update-progress', listener)
    return (): void => {
      ipcRenderer.removeListener('update-progress', listener)
    }
  },
  onUpdateReady: (cb: (info: unknown) => void): (() => void) => {
    const listener = (_e: unknown, info: unknown): void => cb(info)
    ipcRenderer.on('update-ready', listener)
    return (): void => {
      ipcRenderer.removeListener('update-ready', listener)
    }
  },
  onUpdateError: (cb: (error: string) => void): (() => void) => {
    const listener = (_e: unknown, error: string) => cb(error)
    ipcRenderer.on('update-error', listener)
    return () => {
      ipcRenderer.removeListener('update-error', listener)
    }
  },
  // No tokens cross this boundary (audit H4) — the payload only signals that
  // main stored the session; the renderer pulls the profile via supabaseGetProfile.
  onAuthCallbackSuccess: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('auth-callback-success', listener)
    return (): void => {
      ipcRenderer.removeListener('auth-callback-success', listener)
    }
  },
  onOverlayToggle: (cb: (visible: boolean) => void): (() => void) => {
    const listener = (_e: unknown, visible: boolean): void => cb(visible)
    ipcRenderer.on('overlay-toggled', listener)
    return (): void => {
      ipcRenderer.removeListener('overlay-toggled', listener)
    }
  },
  onScreenProtectionToggle: (cb: (enabled: boolean) => void): (() => void) => {
    const listener = (_e: unknown, enabled: boolean): void => cb(enabled)
    ipcRenderer.on('screen-protection-toggled', listener)
    return (): void => {
      ipcRenderer.removeListener('screen-protection-toggled', listener)
    }
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore: electronAPI is provided by @electron-toolkit/preload but might not be in the lib types
  window.electron = electronAPI
  // @ts-ignore: api is our custom bridge object
  window.api = api
}
