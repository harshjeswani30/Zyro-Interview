import React, { useState, useCallback, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence, MotionConfig } from 'framer-motion'
import { parseResumePDF, refineResumeWithAI, initAI, SessionData } from '../services/aiService'
import {
  coerceResponseLanguages,
  languageLabel,
  type LanguageCode
} from '../services/pipeline/languagePolicy'
import ZyroMascot from './ZyroMascot'
import Tooltip from './Tooltip'
import CloudSyncButton from './CloudSyncButton'
import MinimalUpdateButton from './MinimalUpdateButton'
import TeleprompterText from './TeleprompterText'
import ProfileWizard from './ProfileWizard'
import KbAddForm from './KbAddForm'
import AiSourcePanel, { type ProviderId, type ProviderStatus } from './AiSourcePanel'
import FinalCheck from './FinalCheck'
import {
  mergeLinked,
  readLinkedProviders,
  startupReconnectMessage,
  writeLinkedProviders,
  type SessionCheckResult
} from '../services/providerSessions'
import ResumeLibrary, { type ResumeBusyStage } from './ResumeLibrary'
import {
  LAST_PROFILE_STEP,
  canOpenProfileStep,
  firstInvalidProfileStep,
  isProfileStepValid,
  type ProfilePatch,
  type ProfileStep,
  type ProfileValues
} from './profileWizardModel'
import '../assets/aiSource.css'

/** Width of the sidebar's quick menu (Terms / Privacy / Help), in px. */
const QUICK_MENU_WIDTH = 200

const HAMBURGER_VARIANTS = {
  top: {
    open: {
      rotate: ['0deg', '0deg', '45deg'],
      top: ['28%', '50%', '50%']
    },
    closed: {
      rotate: ['45deg', '0deg', '0deg'],
      top: ['50%', '50%', '28%']
    }
  },
  middle: {
    open: {
      rotate: ['0deg', '0deg', '-45deg']
    },
    closed: {
      rotate: ['-45deg', '0deg', '0deg']
    }
  },
  bottom: {
    open: {
      rotate: ['0deg', '0deg', '45deg'],
      top: ['72%', '50%', '50%'],
      left: '50%',
      opacity: [1, 0.4, 0],
      scaleX: [1, 0.4, 0]
    },
    closed: {
      rotate: ['45deg', '0deg', '0deg'],
      top: ['50%', '50%', '72%'],
      left: 'calc(50% + 4px)',
      opacity: [0, 0.4, 1],
      scaleX: [0, 0.4, 1]
    }
  }
}

function AnimatedHamburgerButton({
  active,
  onClick
}: {
  active: boolean
  onClick: (e: React.MouseEvent) => void
}): React.ReactElement {
  return (
    <MotionConfig
      transition={{
        duration: 0.35,
        ease: 'easeInOut'
      }}
    >
      <motion.button
        type="button"
        initial={false}
        animate={active ? 'open' : 'closed'}
        onClick={onClick}
        className="no-drag"
        style={{
          position: 'relative',
          width: '34px',
          height: '34px',
          borderRadius: '9px',
          background: active ? 'rgba(139, 92, 246, 0.25)' : 'rgba(255, 255, 255, 0.04)',
          border: active ? '1px solid rgba(167, 139, 250, 0.5)' : '1px solid rgba(255, 255, 255, 0.08)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          outline: 'none',
          padding: 0,
          boxShadow: active ? '0 0 14px rgba(139, 92, 246, 0.35)' : 'none',
          transition: 'background 0.2s, border-color 0.2s, box-shadow 0.2s',
          marginLeft: 'auto',
          flexShrink: 0
        }}
      >
        <motion.span
          variants={HAMBURGER_VARIANTS.top}
          style={{
            position: 'absolute',
            height: '2px',
            width: '18px',
            background: active ? '#c4b5fd' : '#ffffff',
            borderRadius: '2px',
            left: '50%',
            top: '28%',
            x: '-50%',
            y: '-50%'
          }}
        />
        <motion.span
          variants={HAMBURGER_VARIANTS.middle}
          style={{
            position: 'absolute',
            height: '2px',
            width: '18px',
            background: active ? '#c4b5fd' : '#ffffff',
            borderRadius: '2px',
            left: '50%',
            top: '50%',
            x: '-50%',
            y: '-50%'
          }}
        />
        <motion.span
          variants={HAMBURGER_VARIANTS.bottom}
          style={{
            position: 'absolute',
            height: '2px',
            width: '10px',
            background: active ? '#c4b5fd' : '#ffffff',
            borderRadius: '2px',
            top: '72%',
            left: 'calc(50% + 4px)',
            x: '-50%',
            y: '-50%',
            transformOrigin: 'center right'
          }}
        />
      </motion.button>
    </MotionConfig>
  )
}
// Knowledge-base indexing and retrieval live in the main process (src/main/localVectorDb.ts)
// Lucide imports removed as we use raw SVGs for exact reference matching

const STORAGE_KEY = 'interview_assistant_session'

const LANGUAGES = [
  // 'auto' lets Whisper detect the language per utterance, which is the only way
  // to handle a Hindi/English code-switched interview — pinning en-US made Whisper
  // translate Hindi speech into garbled English. Kept first so it is the default.
  { code: 'auto', label: '🌐 Hinglish / Auto-detect' },
  { code: 'en-US', label: '🇺🇸 English (US)' },
  { code: 'en-GB', label: '🇬🇧 English (UK)' },
  { code: 'hi-IN', label: '🇮🇳 Hindi' },
  { code: 'es-ES', label: '🇪🇸 Spanish' },
  { code: 'fr-FR', label: '🇫🇷 French' },
  { code: 'de-DE', label: '🇩🇪 German' },
  { code: 'it-IT', label: '🇮🇹 Italian' },
  { code: 'ja-JP', label: '🇯🇵 Japanese' },
  { code: 'nl-NL', label: '🇳🇱 Dutch' },
  { code: 'pt-BR', label: '🇧🇷 Portuguese' },
  { code: 'ru-RU', label: '🇷🇺 Russian' }
]

// Answer languages the copilot can be configured to REPLY in. This is separate from
// the STT `LANGUAGES` above (which only picks the transcription language). The user
// selects 1 or 2 of these; the interviewer speaking any other language falls back to
// English. Codes are LanguageCode values (see languagePolicy).
interface ResponseLanguageOption {
  id: LanguageCode
  name: string
  icon: string
  tag: string
}

// Exactly the ten languages Deepgram Nova-3 multilingual can hear on one streaming
// connection. Anything outside this set cannot be transcribed live at all -- the
// recogniser would return confident text in the nearest language it does know -- so
// offering it would be worse than leaving it out. See LanguageCode in languagePolicy.
const RESPONSE_LANGUAGES: ResponseLanguageOption[] = [
  { id: 'en', name: 'English', icon: '🇺🇸', tag: 'Default · Universal fallback' },
  { id: 'hi', name: 'Hindi', icon: '🇮🇳', tag: 'Hinglish (Roman script)' },
  { id: 'es', name: 'Spanish', icon: '🇪🇸', tag: 'Español' },
  { id: 'fr', name: 'French', icon: '🇫🇷', tag: 'Français' },
  { id: 'de', name: 'German', icon: '🇩🇪', tag: 'Deutsch' },
  { id: 'it', name: 'Italian', icon: '🇮🇹', tag: 'Italiano' },
  { id: 'ja', name: 'Japanese', icon: '🇯🇵', tag: 'Romanized' },
  { id: 'nl', name: 'Dutch', icon: '🇳🇱', tag: 'Nederlands' },
  { id: 'pt', name: 'Portuguese', icon: '🇧🇷', tag: 'Português' },
  { id: 'ru', name: 'Russian', icon: '🇷🇺', tag: 'Romanized' }
]

interface CodingLanguageOption {
  id: string
  name: string
  icon: string
  tag: string
}

const CODING_LANGUAGES: CodingLanguageOption[] = [
  { id: 'Python', name: 'Python', icon: '🐍', tag: 'AI & Data / Scripting' },
  { id: 'JavaScript', name: 'JavaScript', icon: '💛', tag: 'Web & Fullstack' },
  { id: 'TypeScript', name: 'TypeScript', icon: '💙', tag: 'Frontend & Node' },
  { id: 'Java', name: 'Java', icon: '☕', tag: 'Enterprise & Android' },
  { id: 'C++', name: 'C++', icon: '⚙️', tag: 'DSA & Systems' },
  { id: 'SQL', name: 'SQL', icon: '🗄️', tag: 'Database & Analytics' },
  { id: 'C#', name: 'C#', icon: '💠', tag: '.NET & Game Dev' },
  { id: 'Go', name: 'Go (Golang)', icon: '🐹', tag: 'Cloud & Microservices' },
  { id: 'Rust', name: 'Rust', icon: '🦀', tag: 'High-Performance' },
  { id: 'Kotlin', name: 'Kotlin', icon: '🤖', tag: 'Android & Server' },
  { id: 'Swift', name: 'Swift', icon: '🍎', tag: 'iOS & macOS' },
  { id: 'PHP', name: 'PHP', icon: '🐘', tag: 'Backend Web' },
  { id: 'Ruby', name: 'Ruby', icon: '💎', tag: 'Rails & Scripting' }
]

interface Resume {
  id: string
  name: string
  text: string
}

interface SavedData {
  name: string
  role: string
  company: string
  language: string
  resumes: Resume[]
  selectedResumeId: string
  autoAnswer: boolean
  experienceLevel: 'fresher' | 'experienced'
  experienceDuration?: string
  workHistory?: string
  codingLanguage?: string
  interviewContent?: string
  activeKbId?: string
  /** 1–2 answer languages the copilot replies in (English fallback otherwise). */
  responseLanguages?: string[]
}

interface UserProfile {
  id?: string
  email?: string
  sessions_balance?: number
  phone_sessions_balance?: number
  trial_seconds_used?: number
  unlimited_expires_at?: string
  byok_expires_at?: string
  [key: string]: unknown
}

export default function SetupPage({
  userProfile,
  onLogout,
  onGoToMicTest,
  startBlockedReason,
  onStartBlockedHandled
}: {
  userProfile?: UserProfile | null
  onLogout?: () => void
  /** Called instead of directly launching the overlay, so App can show the mic/speaker test screen */
  onGoToMicTest?: (sessionData: unknown) => void
  /** Why the last start-interview was refused after the mic test (App routes back here). */
  startBlockedReason?: string | null
  onStartBlockedHandled?: () => void
}): React.ReactElement {
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [company, setCompany] = useState('')
  const [language, setLanguage] = useState(LANGUAGES[0].code)
  const [resumeFile, setResumeFile] = useState<{ name: string; data: string } | null>(null)
  const [resumes, setResumes] = useState<Resume[]>([])
  const [selectedResumeId, setSelectedResumeId] = useState('')
  const [isParsing, setIsParsing] = useState(false)
  const [step, setStep] = useState<1 | 2 | 3 | 'knowledge_base' | 'ai_source'>(1)
  // -- AI Source (Own Account) State --------------------------------------------
  const [aiSource, setAiSource] = useState<'gateway' | 'own_account'>(() => {
    try { return (localStorage.getItem('zyro_ai_source') as any) || 'gateway' } catch { return 'gateway' }
  })
  const [chatgptStatus, setChatgptStatus] = useState<'checking' | 'connected' | 'disconnected' | 'expired'>('checking')
  const [ownAccountSessionWarning, setOwnAccountSessionWarning] = useState<string | null>(null)
  const [claudeStatus, setClaudeStatus] = useState<'checking' | 'connected' | 'disconnected' | 'expired'>('checking')
  const [geminiStatus, setGeminiStatus] = useState<'checking' | 'connected' | 'disconnected' | 'expired'>('checking')
  const [glmStatus, setGlmStatus] = useState<'checking' | 'connected' | 'disconnected' | 'expired'>('checking')
  const [providerLoading, setProviderLoading] = useState<'chatgpt' | 'claude' | 'gemini' | 'glm' | null>(null)

  // AI Source step: one login / logout flow for every own-account provider (the four
  // copies of this used to live inline, one per provider card).
  const providerStatusSetters: Record<ProviderId, (s: ProviderStatus) => void> = {
    chatgpt: setChatgptStatus,
    claude: setClaudeStatus,
    gemini: setGeminiStatus,
    glm: setGlmStatus
  }
  // Providers the user has linked (persisted). A failed re-login keeps the account
  // linked, so the next launch still asks to reconnect it. Only Disconnect unlinks.
  const setLinked = (p: ProviderId, linked: boolean): void => {
    const cur = readLinkedProviders(window.localStorage)
    writeLinkedProviders(window.localStorage, linked ? [...cur, p] : cur.filter((x) => x !== p))
  }
  const connectProvider = async (p: ProviderId): Promise<void> => {
    setProviderLoading(p)
    providerStatusSetters[p]('checking')
    try {
      const res = await window.api.openProviderLogin(p)
      providerStatusSetters[p](res.connected ? 'connected' : 'disconnected')
      if (res.connected) setLinked(p, true)
    } catch {
      providerStatusSetters[p]('disconnected')
    } finally {
      setProviderLoading(null)
    }
  }
  const disconnectProviderAccount = async (p: ProviderId): Promise<void> => {
    await window.api.disconnectProvider(p)
    providerStatusSetters[p]('disconnected')
    setLinked(p, false)
  }
  const [activeKbId, setActiveKbId] = useState('')
  const [kbs, setKbs] = useState<{ id: string; title: string; created_at: string }[]>([])
  const [newKbTitle, setNewKbTitle] = useState('')
  const [newKbContent, setNewKbContent] = useState('')
  const [kbLoading, setKbLoading] = useState(false)
  const [error, setError] = useState('')
  // Non-error note from résumé extraction (e.g. saved as plain text).
  const [resumeNotice, setResumeNotice] = useState('')
  const [autoAnswer, setAutoAnswer] = useState(true)
  const [experienceLevel, setExperienceLevel] = useState<'fresher' | 'experienced'>('fresher')
  const [experienceDuration, setExperienceDuration] = useState('')
  const [workHistory, setWorkHistory] = useState('')
  const [codingLanguage, setCodingLanguage] = useState('Python')
  // Answer language selection (1–2 entries; defaults to Hindi single-mode so existing
  // behavior is preserved). Mode (single vs dual) is DERIVED from the length.
  const [responseLanguages, setResponseLanguages] = useState<LanguageCode[]>(['en'])
  // Profile Setup wizard: which of its 4 sub-steps is showing, and which way we moved.
  const [profileStep, setProfileStep] = useState<ProfileStep>(0)
  const [profileStepDir, setProfileStepDir] = useState<1 | -1>(1)
  const [isSidebarMenuOpen, setIsSidebarMenuOpen] = useState(false)
  const menuContainerRef = React.useRef<HTMLDivElement>(null)
  const quickMenuRef = React.useRef<HTMLDivElement>(null)
  const [quickMenuPos, setQuickMenuPos] = useState<{ top: number; left: number } | null>(null)
  const [interviewContent, setInterviewContent] = useState('')
  // Which stage of adding a resume is running (shown on the Parse/Save button).
  const [resumeStage, setResumeStage] = useState<ResumeBusyStage>(null)
  const [manualResumeTitle, setManualResumeTitle] = useState('')
  const [manualResumeText, setManualResumeText] = useState('')
  const [showPaywall, setShowPaywall] = useState(false)
  const [showEmail, setShowEmail] = useState(false)

  // -- Auto-Update state ---------------------------------------
  const [updateInfo, setUpdateInfo] = useState<{ version: string } | null>(null)
  const [updateProgress, setUpdateProgress] = useState(0)
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'available' | 'downloading' | 'ready'>('idle')
  const [updateError, setUpdateError] = useState<string | null>(null)

  const sessionsBalance = Number((userProfile?.sessions_balance ?? 0).toFixed(1))
  const trialUsed = userProfile?.trial_seconds_used ?? 0
  const TRIAL_LIMIT = 600
  const trialRemainingSeconds = Math.max(0, TRIAL_LIMIT - trialUsed)

  // -- Subscription & BYOK State ---------------------------------
  let unlimitedDaysLeft = 0
  if (userProfile?.unlimited_expires_at) {
    const expDate = new Date(userProfile.unlimited_expires_at)
    const msLeft = expDate.getTime() - Date.now()
    if (msLeft > 0) {
      unlimitedDaysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24))
    }
  }

  let hasByokAccess = false
  if (userProfile?.byok_expires_at) {
    const byokExpDate = new Date(userProfile.byok_expires_at)
    if (byokExpDate.getTime() > Date.now()) {
      hasByokAccess = true
    }
  }

  const [showByokPaywall, setShowByokPaywall] = useState(false)
  const [byokRefreshing, setByokRefreshing] = useState(false)
  const [byokStillLocked, setByokStillLocked] = useState(false)
  const [showByokUnlocked, setShowByokUnlocked] = useState(false)
  // Unlimited fair use: the plan is already running a session on another machine.
  const [showSessionInUse, setShowSessionInUse] = useState(false)

  // start-interview refusals, wherever they came from (direct start or after the
  // mic test), land on the matching explanation.
  const showStartBlocked = useCallback((reason: string | undefined): void => {
    if (reason === 'own_account_locked') setShowByokPaywall(true)
    else if (reason === 'session_in_use') setShowSessionInUse(true)
    else setShowPaywall(true)
  }, [])

  useEffect(() => {
    if (!startBlockedReason) return
    showStartBlocked(startBlockedReason)
    onStartBlockedHandled?.()
  }, [startBlockedReason, onStartBlockedHandled, showStartBlocked])

  // Payment happens on the website; App keeps the profile in sync (realtime + 6s poll +
  // window focus). The moment the unlock lands while the paywall is open, swap it for
  // a confirmation so the user knows Own Account is ready.
  useEffect(() => {
    if (showByokPaywall && hasByokAccess) {
      setShowByokPaywall(false)
      setByokStillLocked(false)
      setShowByokUnlocked(true)
    }
  }, [showByokPaywall, hasByokAccess])

  const refreshByokStatus = useCallback(async (): Promise<void> => {
    setByokRefreshing(true)
    setByokStillLocked(false)
    try {
      const profile = await window.api.supabaseGetProfile()
      if (profile) {
        window.dispatchEvent(new CustomEvent('force-profile-refresh', { detail: profile }))
        const exp = (profile as { byok_expires_at?: string }).byok_expires_at
        if (!exp || new Date(exp).getTime() <= Date.now()) setByokStillLocked(true)
      }
    } catch {
      setByokStillLocked(true)
    } finally {
      setByokRefreshing(false)
    }
  }, [])

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }


  // These flags tell the answer pipeline (aiService) which accounts to use. A status of
  // 'checking' is not written: during the startup check the flags keep their last
  // known value instead of all flipping to false for a few seconds.
  useEffect(() => {
    const flags: [string, typeof chatgptStatus][] = [
      ['zyro_chatgpt_connected', chatgptStatus],
      ['zyro_claude_connected', claudeStatus],
      ['zyro_gemini_connected', geminiStatus],
      ['zyro_glm_connected', glmStatus]
    ]
    for (const [key, status] of flags) {
      if (status !== 'checking') localStorage.setItem(key, String(status === 'connected'))
    }
  }, [chatgptStatus, claudeStatus, geminiStatus, glmStatus])

  // Every app launch: check each own account FOR REAL (a live request through its
  // session, not just "a cookie exists"). If the user is on Own Accounts and ANY account
  // they linked no longer works, ask them to reconnect it. Offline: wait for the
  // network instead of reporting healthy sessions as expired.
  useEffect(() => {
    const asStatus = (s: 'valid' | 'expired' | 'disconnected'): 'connected' | 'expired' | 'disconnected' =>
      s === 'valid' ? 'connected' : s
    let cancelled = false
    const validate = async (): Promise<void> => {
      setChatgptStatus('checking'); setClaudeStatus('checking'); setGeminiStatus('checking'); setGlmStatus('checking')
      try {
        const r: SessionCheckResult = await window.api.validateProviderSessions()
        if (cancelled) return
        setChatgptStatus(asStatus(r.chatgpt))
        setClaudeStatus(asStatus(r.claude))
        setGeminiStatus(asStatus(r.gemini))
        setGlmStatus(asStatus(r.glm))
        const linked = mergeLinked(readLinkedProviders(window.localStorage), r)
        writeLinkedProviders(window.localStorage, linked)
        const usingOwn = (() => { try { return localStorage.getItem('zyro_ai_source') === 'own_account' } catch { return false } })()
        setOwnAccountSessionWarning(startupReconnectMessage(usingOwn, linked, r))
      } catch {
        if (cancelled) return
        setChatgptStatus('disconnected'); setClaudeStatus('disconnected'); setGeminiStatus('disconnected'); setGlmStatus('disconnected')
      }
    }
    const onOnline = (): void => { void validate() }
    if (navigator.onLine) void validate()
    else window.addEventListener('online', onOnline, { once: true })
    return () => {
      cancelled = true
      window.removeEventListener('online', onOnline)
    }
  }, [])
  useEffect(() => {
    const cleanup = window.api.onInterviewEnd(() => {
      setStep(3)
      setError('')
      // Small delay to ensure Supabase update is fully processed
      setTimeout(() => {
        window.api.supabaseGetProfile()
      }, 500)
    })
    return () => {
      if (cleanup) cleanup()
    }
  }, [])

  useEffect(() => {
    if (isSidebarMenuOpen) {
      document.body.classList.add('quick-menu-active')
    } else {
      document.body.classList.remove('quick-menu-active')
    }
    return () => {
      document.body.classList.remove('quick-menu-active')
    }
  }, [isSidebarMenuOpen])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node
      // The menu itself is portalled to <body>, so it is outside menuContainerRef.
      if (quickMenuRef.current?.contains(target)) return
      if (menuContainerRef.current && !menuContainerRef.current.contains(target)) {
        setIsSidebarMenuOpen(false)
      }
    }
    if (isSidebarMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside)
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isSidebarMenuOpen])

  // The quick menu is rendered into <body> (see below) because the sidebar clips
  // its overflow and the main content stacks above it, which cut the menu off at
  // the sidebar's right edge. So it is placed in viewport coordinates, under the
  // hamburger, and kept inside the window.
  const placeQuickMenu = useCallback(() => {
    const r = menuContainerRef.current?.getBoundingClientRect()
    if (!r) return
    setQuickMenuPos({ top: r.bottom + 8, left: Math.max(8, Math.min(r.left, window.innerWidth - QUICK_MENU_WIDTH - 8)) })
  }, [])

  useEffect(() => {
    if (!isSidebarMenuOpen) return
    placeQuickMenu()
    window.addEventListener('resize', placeQuickMenu)
    return () => window.removeEventListener('resize', placeQuickMenu)
  }, [isSidebarMenuOpen, placeQuickMenu])

  // -- Wire up auto-update events ------------------------------
  useEffect(() => {
    let cancelled = false
    let latestInfo: { version: string } | null = null

    window.api.getUpdateState?.().then((state) => {
      if (cancelled || !state) return
      if (state.info) {
        latestInfo = state.info
        setUpdateInfo(state.info)
      }
      setUpdateProgress(state.progress ?? 0)
      setUpdateStatus(state.status ?? 'idle')
      setUpdateError(state.error ?? null)
    }).catch(() => {})

    const unsubAvailable = window.api.onUpdateAvailable((info) => {
      const typed = info as { version: string }
      latestInfo = typed
      setUpdateInfo(typed)
      setUpdateError(null)
      setUpdateStatus((prev) => (prev === 'ready' || prev === 'downloading' ? prev : 'available'))
    })
    const unsubProgress = window.api.onUpdateProgress((p) => {
      const typed = p as { percent: number }
      setUpdateError(null)
      setUpdateStatus((prev) => {
        if (prev === 'ready') return 'ready'
        setUpdateProgress(Math.floor(typed.percent))
        return 'downloading'
      })
    })
    const unsubReady = window.api.onUpdateReady((info) => {
      const typed = info as { version: string }
      latestInfo = typed
      setUpdateInfo(typed)
      setUpdateError(null)
      setUpdateProgress(100)
      setUpdateStatus('ready')
    })
    const unsubError = window.api.onUpdateError((err) => {
      setUpdateError(err || 'Update failed')
      setUpdateProgress(0)
      setUpdateStatus((prev) => {
        if (prev === 'ready') return 'ready'
        return latestInfo ? 'available' : 'idle'
      })
    })
    return () => {
      cancelled = true
      unsubAvailable()
      unsubProgress()
      unsubReady()
      unsubError()
    }
  }, [])



  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const saved: SavedData = JSON.parse(raw)
      setName(saved.name || '')
      setRole(saved.role || '')
      if (saved) {
        if (saved.name) setName(saved.name)
        if (saved.role) setRole(saved.role)
        if (saved.company) setCompany(saved.company)
        if (saved.language) setLanguage(saved.language)
        setAutoAnswer(saved.autoAnswer ?? true)
        setExperienceLevel(saved.experienceLevel || 'fresher')
        setExperienceDuration(saved.experienceDuration || '')
        setWorkHistory(saved.workHistory || '')
        setCodingLanguage(saved.codingLanguage || 'Python')
        setResponseLanguages(coerceResponseLanguages(saved.responseLanguages, saved.language))
        setInterviewContent(saved.interviewContent || '')
        setActiveKbId(saved.activeKbId || '')
        setResumes(saved.resumes || [])
        setSelectedResumeId(saved.selectedResumeId || '')
        if (saved.selectedResumeId && saved.resumes?.length > 0) {
          setStep(3)
        } else if (saved.resumes?.length > 0) {
          setStep(2)
        }
      }
    } catch {
      /* ignore */
    }
  }, [])

  const saveData = useCallback(
    (overrides: Partial<SavedData> = {}): void => {
      const data: SavedData = {
        name,
        role,
        company,
        language,
        resumes,
        selectedResumeId,
        autoAnswer,
        experienceLevel,
        experienceDuration,
        workHistory,
        codingLanguage,
        responseLanguages,
        interviewContent,
        activeKbId,
        ...overrides
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    },
    [name, role, company, language, resumes, selectedResumeId, autoAnswer, experienceLevel, experienceDuration, workHistory, codingLanguage, responseLanguages, interviewContent, activeKbId]
  )

  // -- Profile Setup wizard ------------------------------------------------------
  const profileValues: ProfileValues = {
    name,
    role,
    company,
    autoAnswer,
    responseLanguages,
    codingLanguage,
    experienceLevel,
    experienceDuration,
    workHistory
  }

  const updateProfile = (patch: ProfilePatch): void => {
    if (patch.name !== undefined) setName(patch.name)
    if (patch.role !== undefined) setRole(patch.role)
    if (patch.company !== undefined) setCompany(patch.company)
    if (patch.autoAnswer !== undefined) setAutoAnswer(patch.autoAnswer)
    if (patch.responseLanguages !== undefined) setResponseLanguages(patch.responseLanguages)
    if (patch.codingLanguage !== undefined) setCodingLanguage(patch.codingLanguage)
    if (patch.experienceLevel !== undefined) setExperienceLevel(patch.experienceLevel)
    if (patch.experienceDuration !== undefined) setExperienceDuration(patch.experienceDuration)
    if (patch.workHistory !== undefined) setWorkHistory(patch.workHistory)
    if (error) setError('')
    saveData(patch)
  }

  const goToProfileStep = (target: ProfileStep): void => {
    if (target === profileStep) return
    setProfileStepDir(target > profileStep ? 1 : -1)
    setProfileStep(target)
  }

  const isProfileComplete = firstInvalidProfileStep(profileValues) === null
  const canAdvanceProfile =
    profileStep === LAST_PROFILE_STEP ? isProfileComplete : isProfileStepValid(profileStep, profileValues)

  const advanceProfile = (): void => {
    if (!canAdvanceProfile) return
    if (profileStep < LAST_PROFILE_STEP) {
      goToProfileStep((profileStep + 1) as ProfileStep)
    } else {
      setError('')
      setStep(2)
    }
  }

  // Coming back to Profile Setup (e.g. "Start" bounced us here because the name is
  // missing): never leave the wizard sitting past a step with a missing field.
  useEffect(() => {
    if (step !== 1) return
    if (!canOpenProfileStep(profileStep, profileValues)) {
      const firstMissing = firstInvalidProfileStep(profileValues)
      if (firstMissing !== null) {
        setProfileStepDir(-1)
        setProfileStep(firstMissing)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  const handlePickResume = useCallback(async () => {
    const file = await window.api.pickResume()
    if (!file) return
    setResumeFile({ name: file.name || 'resume', data: file.data })
    setError('')
  }, [])

  // Drag-and-drop on the Resume Library drop zone: same shape as pickResume (base64).
  const handleDropResume = useCallback((file: File) => {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setError('Failed to parse resume: Only PDF files can be dropped here.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result || '')
      setResumeFile({ name: file.name, data: url.slice(url.indexOf(',') + 1) })
      setError('')
    }
    reader.onerror = () => setError('Failed to parse resume: The file could not be read.')
    reader.readAsDataURL(file)
  }, [])

  const handleParseResume = useCallback(async () => {
    if (!resumeFile) {
      setError('Please select a resume first.')
      return
    }
    setIsParsing(true)
    setError('')
    try {
      initAI({
        name: name || 'Candidate',
        role,
        company,
        language,
        resumeText: '',
        autoAnswer,
        experienceLevel,
        experienceDuration: experienceLevel === 'experienced' ? experienceDuration : undefined,
        workHistory: experienceLevel === 'experienced' ? workHistory : undefined,
        codingLanguage,
        responseLanguages,
        interviewContent: interviewContent.trim() ? interviewContent.trim() : undefined,
        activeKbId: activeKbId || undefined
      })
      setResumeNotice('')
      setResumeStage('reading')
      const rawText = await parseResumePDF(resumeFile.data)
      if (!rawText.trim()) throw new Error('No text could be read from this PDF.')
      setResumeStage('refining')
      const refined = await refineResumeWithAI(rawText)
      setResumeNotice(refined.warning || '')
      const newResume: Resume = {
        id: Date.now().toString(),
        name: resumeFile.name || 'Resume',
        text: refined.text
      }
      const updatedResumes = [...resumes, newResume]
      setResumes(updatedResumes)
      setSelectedResumeId(newResume.id)
      setResumeFile(null)
      saveData({ resumes: updatedResumes, selectedResumeId: newResume.id })
      setError('')
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      setError(`Failed to parse resume: ${message}`)
    } finally {
      setIsParsing(false)
      setResumeStage(null)
    }
  }, [resumeFile, name, role, company, language, autoAnswer, resumes, saveData, experienceLevel, experienceDuration, workHistory, codingLanguage, responseLanguages, interviewContent, activeKbId])

  const handleSaveManualResume = useCallback(async () => {
    if (!manualResumeText.trim()) {
      setError('Please enter or paste your resume text.')
      return
    }
    const title = manualResumeTitle.trim() || `Resume ${resumes.length + 1}`
    setIsParsing(true)
    setError('')
    try {
      initAI({
        name: name || 'Candidate',
        role,
        company,
        language,
        resumeText: '',
        autoAnswer,
        experienceLevel,
        experienceDuration: experienceLevel === 'experienced' ? experienceDuration : undefined,
        workHistory: experienceLevel === 'experienced' ? workHistory : undefined,
        codingLanguage,
        responseLanguages,
        interviewContent: interviewContent.trim() ? interviewContent.trim() : undefined,
        activeKbId: activeKbId || undefined
      })
      setResumeNotice('')
      setResumeStage('refining')
      let refinedText = ''
      try {
        const refined = await refineResumeWithAI(manualResumeText.trim())
        refinedText = refined.text
        setResumeNotice(refined.warning || '')
      } catch {
        refinedText = manualResumeText.trim()
      }
      const newResume: Resume = {
        id: Date.now().toString(),
        name: title,
        text: refinedText || manualResumeText.trim()
      }
      const updatedResumes = [...resumes, newResume]
      setResumes(updatedResumes)
      setSelectedResumeId(newResume.id)
      setManualResumeTitle('')
      setManualResumeText('')
      saveData({ resumes: updatedResumes, selectedResumeId: newResume.id })
      setError('')
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      setError(`Failed to save resume: ${message}`)
    } finally {
      setIsParsing(false)
      setResumeStage(null)
    }
  }, [manualResumeTitle, manualResumeText, name, role, company, language, autoAnswer, resumes, saveData, experienceLevel, experienceDuration, workHistory, codingLanguage, responseLanguages, interviewContent, activeKbId])

  const handleStartInterview = useCallback(async () => {
    if (!name || !role) {
      setError('Please fill in your name and role.')
      setStep(1)
      return
    }
    const selectedResume = resumes.find((r) => r.id === selectedResumeId)
    if (!selectedResume) {
      setError('Please select a resume or upload one.')
      setStep(2)
      return
    }

    const isOwnAccount = aiSource === 'own_account'

    if (isOwnAccount) {
      // Own Account needs the unlock — not credits. Credits are only for Zyro Gateway.
      if (!hasByokAccess) {
        setShowByokPaywall(true)
        return
      }
      try {
        const statuses = await Promise.all(
          (['chatgpt', 'claude', 'gemini', 'glm'] as const).map((p) =>
            window.api.getProviderStatus(p).then((s) => !!s?.connected).catch(() => false)
          )
        )
        // getProviderStatus only sees whether a login cookie exists. No cookie means
        // disconnected. A cookie does NOT overrule a verified 'expired' from the startup
        // check (the cookie of a dead session is still there).
        const ids = ['chatgpt', 'claude', 'gemini', 'glm'] as const
        const usable = ids.map((p, i) => {
          if (!statuses[i]) return false
          const current = { chatgpt: chatgptStatus, claude: claudeStatus, gemini: geminiStatus, glm: glmStatus }[p]
          return current !== 'expired'
        })
        ids.forEach((p, i) => {
          if (!statuses[i]) providerStatusSetters[p]('disconnected')
          else if (usable[i]) providerStatusSetters[p]('connected')
        })
        if (!usable.some(Boolean)) {
          setOwnAccountSessionWarning('None of your own accounts (ChatGPT, Claude, Gemini or GLM) is currently connected. Please link at least one provider account in the AI Source tab, or switch to Zyro AI Gateway.')
          return
        }
      } catch (err) {
        console.warn('Failed to verify provider sessions before start:', err)
      }
    } else if (unlimitedDaysLeft <= 0 && sessionsBalance <= 0 && trialRemainingSeconds <= 0) {
      setShowPaywall(true)
      return
    }

    setError('')
    const sessionData: SessionData = {
      name,
      role,
      company,
      language,
      resumeText: selectedResume.text || '',
      autoAnswer,
      experienceLevel,
      experienceDuration: experienceLevel === 'experienced' ? experienceDuration : undefined,
      workHistory: experienceLevel === 'experienced' && workHistory.trim() ? workHistory.trim() : undefined,
      codingLanguage,
      responseLanguages,
      interviewContent: interviewContent.trim() ? interviewContent.trim() : undefined,
      // Own Account sessions are unmetered: main skips the balance check and billing,
      // and the overlay shows no countdown.
      aiSource,
      activeKbId: activeKbId || undefined,
      // RAG source name of the ACTIVE knowledge base ('kb_<title>', see kb-save).
      // Retrieval is restricted to it, so inactive KBs never leak into answers.
      activeKbSource: (() => {
        const kb = kbs.find((k) => k.id === activeKbId)
        return kb ? `kb_${kb.title}` : undefined
      })()
    }

    console.log('[Setup] Starting Interview with Context:', {
      name: sessionData.name,
      role: sessionData.role,
      resumeLength: sessionData.resumeText?.length
    })

    if (!sessionData.resumeText || sessionData.resumeText.trim().length < 10) {
      setError('The selected resume appears to be empty. Please try uploading it again.')
      setStep(2)
      return
    }

    saveData(sessionData)

    if (onGoToMicTest) {
      // Mic-test flow: pre-warm the gateway token quietly in the background while
      // the user is on the mic/speaker test screen. Do NOT call startInterview here
      // because that would immediately open the overlay window.
      // startInterview will be called by App.tsx once the user clicks "Proceed".
      // Own Account sessions get their (stt-only) token in startInterview instead: a
      // full-scope pre-warm here would fail for a user with no credits.
      if (!isOwnAccount) window.api.prewarmGatewayToken?.().catch(() => {/* silent */})
      onGoToMicTest(sessionData)
    } else {
      // Original flow (scheduled sessions, etc.): call startInterview directly.
      window.api.startInterview(sessionData).then((res: { allowed: boolean; reason?: string } | null) => {
        if (res && !res.allowed) showStartBlocked(res.reason)
      })
    }
  }, [
    name,
    role,
    company,
    language,
    resumes,
    selectedResumeId,
    autoAnswer,
    sessionsBalance,
    trialRemainingSeconds,
    saveData,
    experienceLevel,
    experienceDuration,
    workHistory,
    codingLanguage,
    responseLanguages,
    interviewContent,
    activeKbId,
    kbs,
    onGoToMicTest,
    aiSource,
    hasByokAccess,
    unlimitedDaysLeft,
    showStartBlocked,
    chatgptStatus,
    claudeStatus,
    geminiStatus,
    glmStatus
  ])




  const handleDeleteResume = useCallback(
    (id: string) => {
      const updated = resumes.filter((r) => r.id !== id)
      setResumes(updated)
      // Deleting the active resume leaves none active: the user picks the next one
      // on purpose instead of the AI silently switching to another resume.
      const nextSelected = selectedResumeId === id ? '' : selectedResumeId
      setSelectedResumeId(nextSelected)
      saveData({ resumes: updated, selectedResumeId: nextSelected })
      // Drop the on-device RAG copy now instead of leaving the deleted résumé on disk
      // until the next interview start re-indexes the selected one.
      window.api?.clearLocalContent?.('resume').catch(() => {})
    },
    [resumes, selectedResumeId, saveData]
  )

  const fetchKbs = useCallback(async () => {
    setKbLoading(true)
    try {
      const savedKbs = localStorage.getItem('zyro_local_kbs')
      if (savedKbs) {
        setKbs(JSON.parse(savedKbs))
      } else {
        setKbs([])
      }
    } catch (err: any) {
      console.error('[KB] Failed to fetch local KBs:', err)
      setKbs([])
    } finally {
      setKbLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchKbs()
  }, [fetchKbs])

  const [showKbAddForm, setShowKbAddForm] = useState(false)

  const handleSaveAndProcessKb = useCallback(async () => {
    if (!newKbTitle.trim()) {
      setError('Please provide a title.')
      return
    }
    if (!newKbContent.trim()) {
      setError('Please paste some interview content.')
      return
    }

    setKbLoading(true)
    setError('')

    const savedId = `kb_${Date.now()}`
    const newKbItem = {
      id: savedId,
      title: newKbTitle.trim(),
      content: newKbContent.trim(),
      created_at: new Date().toISOString()
    }

    try {
      console.log('[KB] Indexing locally into localVectorDb...')
      await window.api.kbSave({
        title: newKbTitle.trim(),
        content: newKbContent.trim()
      })

      setKbs(prev => {
        const next = [newKbItem, ...prev.filter(item => item.title !== newKbTitle.trim())]
        localStorage.setItem('zyro_local_kbs', JSON.stringify(next))
        return next
      })

      setActiveKbId(savedId)
      saveData({ activeKbId: savedId })
      setNewKbTitle('')
      setNewKbContent('')
      setShowKbAddForm(false)
      console.log('[KB] Saved locally successfully:', savedId)
    } catch (err: any) {
      console.error('[KB] Save failed:', err)
      setError(`Failed to save: ${err.message}`)
    } finally {
      setKbLoading(false)
    }
  }, [newKbTitle, newKbContent, saveData])


  const handleDeleteKb = useCallback(async (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (!confirm('Are you sure you want to delete this knowledge base material?')) return

    setKbLoading(true)
    setError('')
    try {
      const target = kbs.find((k) => k.id === id)
      await window.api.kbDelete(target?.title ? 'kb_' + target.title : id)

      setKbs(prev => {
        const next = prev.filter(item => item.id !== id)
        localStorage.setItem('zyro_local_kbs', JSON.stringify(next))
        return next
      })

      if (activeKbId === id) {
        setActiveKbId('')
        saveData({ activeKbId: '' })
      }
    } catch (err: any) {
      console.error('[KB] Delete failed:', err)
      setError(`Failed to delete: ${err.message}`)
    } finally {
      setKbLoading(false)
    }
  }, [activeKbId, saveData, fetchKbs])


  return (
    <div className="setup-page relative overflow-hidden">
      {/* Background Effects */}
      <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden">
        <div className="absolute top-1/4 left-1/4 w-[600px] h-[600px] bg-purple-600/10 rounded-full blur-[120px] mix-blend-screen animate-pulse-glow" />
        <div className="absolute bottom-1/4 right-1/4 w-[500px] h-[500px] bg-indigo-600/10 rounded-full blur-[100px] mix-blend-screen animate-pulse-glow" style={{ animationDelay: '2s' }} />
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAiIGhlaWdodD0iMjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGNpcmNsZSBjeD0iMSIgY3k9IjEiIHI9IjEiIGZpbGw9InJnYmEoMjU1LDI1NSwyNTUsMC4wMykiLz48L3N2Zz4=')`,
            maskImage: 'radial-gradient(ellipse at center, black 40%, transparent 100%)',
            WebkitMaskImage: 'radial-gradient(ellipse at center, black 40%, transparent 100%)'
          }}
        />
      </div>

      <div className="setup-container relative z-10">
        {/* Sidebar */}
        <aside className="setup-sidebar">
          {/* Logo Area */}
          <div
            className="sidebar-logo"
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '20px 16px',
              width: '100%',
              boxSizing: 'border-box'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              <div className="logo-box" style={{ width: '42px', height: '42px', flexShrink: 0 }}>
                <ZyroMascot size={42} strokeColor="#a78bfa" />
              </div>
              <span className="logo-text" style={{ fontSize: '15px', fontWeight: 800, color: '#ffffff', letterSpacing: '-0.3px', whiteSpace: 'nowrap' }}>
                Zyro AI
              </span>
            </div>

            <div ref={menuContainerRef} className="no-drag" style={{ position: 'relative', display: 'inline-flex', zIndex: 999999 }}>
              <AnimatedHamburgerButton
                active={isSidebarMenuOpen}
                onClick={(e) => {
                  e.stopPropagation()
                  setIsSidebarMenuOpen((prev) => !prev)
                }}
              />

              {/* Quick Flyout Dropdown Menu — portalled to <body> so the sidebar cannot clip it */}
              {createPortal(
              <AnimatePresence>
                {isSidebarMenuOpen && quickMenuPos && (
                  <>
                    <div
                      className="no-drag"
                      onClick={() => setIsSidebarMenuOpen(false)}
                      style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 999990,
                        background: 'transparent',
                        cursor: 'default'
                      }}
                    />
                    <motion.div
                      ref={quickMenuRef}
                      className="sidebar-quick-menu no-drag"
                      initial={{ opacity: 0, y: -4, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.95 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      style={{
                        position: 'fixed',
                        top: quickMenuPos.top,
                        left: quickMenuPos.left,
                        width: `${QUICK_MENU_WIDTH}px`,
                        transformOrigin: 'top left',
                        zIndex: 999999,
                        pointerEvents: 'auto'
                      }}
                    >
                  {/* 1. Terms and Conditions */}
                  <button
                    type="button"
                    className="sqm-item"
                    onClick={() => {
                      setIsSidebarMenuOpen(false)
                      window.api.openExternal('https://www.zyro-ai.in/terms')
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 256 256" fill="currentColor">
                      <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z" />
                    </svg>
                    <span>Terms & Conditions</span>
                  </button>

                  {/* 2. Privacy Policy */}
                  <button
                    type="button"
                    className="sqm-item"
                    onClick={() => {
                      setIsSidebarMenuOpen(false)
                      window.api.openExternal('https://www.zyro-ai.in/privacy')
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 256 256" fill="currentColor">
                      <path d="M208,80H176V56a48,48,0,0,0-96,0V80H48A16,16,0,0,0,32,96V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V96A16,16,0,0,0,208,80ZM96,56a32,32,0,0,1,64,0V80H96ZM208,208H48V96H208V208Zm-80-64a20,20,0,1,0,20,20A20,20,0,0,0,128,144Z" />
                    </svg>
                    <span>Privacy Policy</span>
                  </button>

                  {/* 3. Help & Support */}
                  <button
                    type="button"
                    className="sqm-item"
                    onClick={() => {
                      setIsSidebarMenuOpen(false)
                      // /help 301s to /contact on the site, so point straight at the target
                      window.api.openExternal('https://www.zyro-ai.in/contact')
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 256 256" fill="currentColor">
                      <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm16-40a16,16,0,1,1-16-16A16,16,0,0,1,144,176Zm-16-96a28,28,0,0,0-28,28,8,8,0,0,0,16,0,12,12,0,1,1,24,0c0,8-4.57,12.79-11.53,17.43C120,131,120,136,120,144a8,8,0,0,0,16,0c0-4.71.69-7.23,4.7-9.87C149,129,160,121.26,160,108A28,28,0,0,0,128,80Z" />
                    </svg>
                    <span>Help & Support</span>
                  </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>,
              document.body
              )}
          </div>
        </div>

          <nav className="sidebar-nav">
            {[
              {
                id: 1,
                label: 'Profile Setup',
                icon: <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M230.92,212c-15.23-26.33-38.7-45.21-66.09-54.16a72,72,0,1,0-73.66,0C63.78,166.79,40.31,185.67,25.08,212a8,8,0,1,0,13.85,8c18.84-32.56,52.14-52,89.07-52s70.23,19.44,89.07,52a8,8,0,1,0,13.85-8ZM72,96a56,56,0,1,1,56,56A56.06,56.06,0,0,1,72,96Z" />
                </svg>
              },
              {
                id: 2,
                label: 'Resume Library',
                icon: <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z" />
                </svg>
              },
              {
                id: 'knowledge_base',
                label: 'Interview Content',
                icon: <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M224,48H32A16,16,0,0,0,16,64V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V64A16,16,0,0,0,224,48Zm0,144H32V64H224V192ZM80,120a8,8,0,0,1,8-8h80a8,8,0,0,1,0,16H88A8,8,0,0,1,80,120Zm0,32a8,8,0,0,1,8-8h80a8,8,0,0,1,0,16H88A8,8,0,0,1,80,152Z" />
                </svg>
              },
              {
                id: 'ai_source',
                label: 'AI Source',
                icon: <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M232,112a56.06,56.06,0,0,0-56-56H136V40a16,16,0,0,0-16-16H72A16,16,0,0,0,56,40V72H32A16,16,0,0,0,16,88v80a16,16,0,0,0,16,16H56v16a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V184h40A56.06,56.06,0,0,0,232,112Z" />
                </svg>
              },
              {
                id: 3,
                label: 'Final Check',
                icon: <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M225.4,92.84l-96-72a8,8,0,0,0-9.6,0l-96,72A8,8,0,0,0,24,104v96a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V104A8,8,0,0,0,225.4,92.84ZM216,200H40V108l88-66,88,66Z" />
                </svg>
              }
            ].map((t) => {
              const isCurrent = step === t.id
              const isPast =
                (step === 3 && (t.id === 1 || t.id === 2 || t.id === 'knowledge_base' || (t.id as any) === 'ai_source')) ||
                ((step as any) === 'ai_source' && (t.id === 1 || t.id === 2 || t.id === 'knowledge_base')) ||
                (step === 'knowledge_base' && (t.id === 1 || t.id === 2)) ||
                (step === 2 && t.id === 1)
              const canClick =
                t.id === 1 ||
                (t.id === 2 && name && role) ||
                (t.id === 'knowledge_base' && name && role) ||
                ((t.id as any) === 'ai_source' && name && role) ||
                (t.id === 3 && selectedResumeId)

              return (
                <button
                  key={t.id}
                  className={`nav-item ${isCurrent ? 'active' : ''} ${isPast ? 'past' : ''} ${!canClick ? 'locked' : ''}`}
                  onClick={() => {
                    if (canClick) {
                      setStep(t.id as any)
                      setShowByokPaywall(false)
                    }
                  }}
                >
                  <span className="nav-icon">
                    {isPast ? (
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="#22c55e" viewBox="0 0 256 256">
                        <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
                      </svg>
                    ) : (
                      t.icon
                    )}
                  </span>
                  <span className="nav-text">{t.label}</span>
                  {(t.id as any) === 'ai_source' && (chatgptStatus === 'connected' || claudeStatus === 'connected' || geminiStatus === 'connected') && (
                    <span style={{
                      position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)',
                      width: '7px', height: '7px', borderRadius: '50%',
                      background: '#22c55e', boxShadow: '0 0 6px #22c55e'
                    }} />
                  )}
                  {isCurrent && <div className="nav-active-glow" />}
                </button>
              )
            })}

            {/* -- Create Session — always accessible, separate from wizard flow -- */}
            {/* This closing bracket is the end of the Create Session special nav render */}
            {/* The original nav items map is split above — the extra closing below is removed */}
          </nav>

          {/* -- Minimal Uiverse Update Button -- */}
          <MinimalUpdateButton
            updateStatus={updateStatus}
            updateInfo={updateInfo}
            updateProgress={updateProgress}
            updateError={updateError}
            onDownload={async () => {
              if (updateStatus !== 'available') return
              setUpdateError(null)
              setUpdateProgress(0)
              setUpdateStatus('downloading')
              try {
                const res = await window.api.downloadUpdate()
                if (res?.alreadyReady) {
                  setUpdateProgress(100)
                  setUpdateStatus('ready')
                } else if (res?.error) {
                  setUpdateError(res.error)
                  setUpdateProgress(0)
                  setUpdateStatus(updateInfo ? 'available' : 'idle')
                }
              } catch (err) {
                setUpdateError(err instanceof Error ? err.message : 'Download failed')
                setUpdateProgress(0)
                setUpdateStatus(updateInfo ? 'available' : 'idle')
              }
            }}
            onInstall={() => window.api.installUpdate()}
            onDismiss={() => setUpdateStatus('idle')}
          />

          <footer className="sidebar-footer-enhanced">
            <div 
              className="user-brief clickable" 
              onClick={() => setShowEmail(!showEmail)}
            >
              <div className="ub-left">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 256 256" className="text-secondary">
                  <path d="M234.38,210a123.36,123.36,0,0,0-60.78-53.23,72,72,0,1,0-91.2,0A123.36,123.36,0,0,0,21.62,210a8,8,0,1,0,13.85,8C49.13,193.53,77.37,180,109,177.8l12.16,30.4a8,8,0,0,0,14.8,0L148.12,177.8c31.63,2.2,59.87,15.73,73.53,40.2a8,8,0,1,0,13.73-8ZM72,96a56,56,0,1,1,56,56A56.06,56.06,0,0,1,72,96Zm56,88.65L120.35,168h15.3ZM136,160h0Z" />
                </svg>
                <span className="user-email-truncate">
                  {showEmail 
                    ? (userProfile?.email || 'Guest User')
                    : ((userProfile as any)?.full_name || userProfile?.email?.split('@')[0] || 'Guest User')
                  }
                </span>
              </div>
              <Tooltip content="Log Out" position="top">
                <button
                  className="sidebar-logout-icon"
                  onClick={async (e) => {
                    e.stopPropagation()
                    await window.api.supabaseLogout()
                    onLogout?.()
                  }}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 256 256">
                    <path d="M120,216a8,8,0,0,1-8,8H48a16,16,0,0,1-16-16V48A16,16,0,0,1,48,32h64a8,8,0,0,1,0,16H48V208h64A8,8,0,0,1,120,216Zm109.66-93.66-40-40a8,8,0,0,0-11.32,11.32L204.69,120H112a8,8,0,0,0,0,16h92.69l-26.35,26.34a8,8,0,0,0,11.32,11.32l40-40A8,8,0,0,0,229.66,122.34Z" />
                  </svg>
                </button>
              </Tooltip>
            </div>

            <div className="sidebar-stat-grid">
              {unlimitedDaysLeft > 0 ? (
                <div className="stat-pill-modern" style={{ background: 'linear-gradient(135deg, rgba(234,179,8,0.15), rgba(202,138,4,0.1))', border: '1px solid rgba(234,179,8,0.3)' }}>
                  <div className="spm-label" style={{ color: '#fef08a' }}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="#eab308" viewBox="0 0 256 256">
                      <path d="M215.79,118.17a8,8,0,0,0-5-5.66L153.18,90.9l14.66-73.33a8,8,0,0,0-13.69-7l-112,120a8,8,0,0,0,3,13l57.63,21.61L88.16,238.43a8,8,0,0,0,13.69,7l112-120A8,8,0,0,0,215.79,118.17ZM109.37,214l10.47-52.38a8,8,0,0,0-5-9.06L62,132.71l84.62-90.66L136.16,94.43a8,8,0,0,0,5,9.06l52.8,19.8Z" />
                    </svg>
                    <span>Unlimited</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                    <span className="spm-value" style={{ color: '#fef08a', fontSize: '15px' }}>{unlimitedDaysLeft} Days</span>
                    <span style={{ fontSize: '9px', color: '#a1a1aa' }}>({sessionsBalance} credits paused)</span>
                  </div>
                </div>
              ) : (
                <div className="stat-pill-modern">
                  <div className="spm-label">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="#8B5CF6" viewBox="0 0 256 256">
                      <path d="M224,48H32A16,16,0,0,0,16,64V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V64A16,16,0,0,0,224,48Zm0,144H32V64H224V192ZM64,128a8,8,0,0,1,8-8H96a8,8,0,0,1,0,16H72A8,8,0,0,1,64,128Zm48,0a8,8,0,0,1,8-8h64a8,8,0,0,1,0,16H120A8,8,0,0,1,112,128Z" />
                    </svg>
                    <span>Sessions</span>
                  </div>
                  <span className="spm-value">{sessionsBalance}</span>
                </div>
              )}
              <div className="stat-pill-modern">
                <div className="spm-label">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="#8B5CF6" viewBox="0 0 256 256">
                    <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z" />
                  </svg>
                  <span>Free Trial</span>
                </div>
                <span className="spm-value">{formatTime(trialRemainingSeconds)}</span>
              </div>
            </div>
          </footer>
        </aside>

        <section className="setup-main-content">
          <header className="step-header-refined">
            <div className="shr-left">
              <h1 className="shr-title">
                {step === 1 && 'Tell us about you'}
                {step === 2 && 'Resume Library'}
                {step === 'knowledge_base' && 'Interview Content'}
                {step === 3 && 'Final Check'}
                {(step as any) === 'ai_source' && 'AI Source'}
              </h1>
              <TeleprompterText
                text={
                  step === 1
                    ? 'Configure your profile, target role, and interview preferences.'
                    : step === 2
                      ? 'Upload, manage, and select your target resume for this session.'
                      : step === 'knowledge_base'
                        ? 'Upload company documents, preparation notes, and cheat sheets.'
                        : (step as any) === 'ai_source'
                          ? 'Select Zyro AI Gateway or link your own account to provide GPT-5 & Sonnet 5 (based on your subscription).'
                          : 'Verify your interview configuration before launching the assistant.'
                }
              />
            </div>
            <div className="shr-right">
              <Tooltip content="Real-time Cloud Sync Active" position="bottom-left">
                <CloudSyncButton
                  onClick={async () => {
                    try {
                      const profile = await window.api.supabaseGetProfile();
                      if (profile) {
                        window.dispatchEvent(new CustomEvent('force-profile-refresh', { detail: profile }));
                      }
                    } catch {}
                  }}
                />
              </Tooltip>
              <Tooltip content="Minimize" position="bottom-left">
                <button className="ov-action-btn minimize no-drag" onClick={() => window.api.minimizeWindow()}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </Tooltip>
              <Tooltip content="Close App" position="bottom-left">
                <button className="ov-action-btn close no-drag" onClick={() => window.api.quitApp()}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </Tooltip>
            </div>
          </header>

          <div
            className="content-scrollable"
            style={
              step === 3
                ? { padding: '20px 28px', display: 'flex', flexDirection: 'column' }
                : step === 2
                  ? { padding: '12px 18px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }
                  : undefined
            }
          >
            {step === 1 && (
              <div className="setup-step fade-in">
                <ProfileWizard
                  step={profileStep}
                  direction={profileStepDir}
                  values={profileValues}
                  languageOptions={RESPONSE_LANGUAGES}
                  codingOptions={CODING_LANGUAGES}
                  onChange={updateProfile}
                  onGoTo={goToProfileStep}
                  onAdvance={advanceProfile}
                />

                {error && <div className="error-modern">{error}</div>}
              </div>
            )}

            {step === 2 && (
              <ResumeLibrary
                resumes={resumes}
                activeId={selectedResumeId}
                onSetActive={(id) => {
                  setSelectedResumeId(id)
                  saveData({ selectedResumeId: id })
                }}
                onDelete={handleDeleteResume}
                pickedFile={
                  resumeFile
                    ? { name: resumeFile.name, sizeLabel: `${((resumeFile.data.length * 3) / 4 / 1024).toFixed(1)} KB` }
                    : null
                }
                onPickFile={handlePickResume}
                onDropFile={handleDropResume}
                onClearFile={() => setResumeFile(null)}
                onParse={handleParseResume}
                busy={isParsing ? resumeStage ?? 'refining' : null}
                manualTitle={manualResumeTitle}
                manualText={manualResumeText}
                onManualTitleChange={setManualResumeTitle}
                onManualTextChange={setManualResumeText}
                onSaveManual={handleSaveManualResume}
                notice={resumeNotice}
                onDismissNotice={() => setResumeNotice('')}
                error={error}
                onDismissError={() => setError('')}
              />
            )}

            {step === 'knowledge_base' && (
              <div className="setup-step fade-in">
                <AnimatePresence mode="wait" initial={false}>
                {showKbAddForm ? (
                  <KbAddForm
                    key="kb-add-form"
                    title={newKbTitle}
                    content={newKbContent}
                    loading={kbLoading}
                    existingTitles={kbs.map((k) => k.title)}
                    onTitleChange={setNewKbTitle}
                    onContentChange={setNewKbContent}
                    onClear={() => { setNewKbTitle(''); setNewKbContent('') }}
                    onCancel={() => setShowKbAddForm(false)}
                    onSave={handleSaveAndProcessKb}
                  />
                ) : (
                  <motion.div
                    key="kb-dashboard"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, transition: { duration: 0.2 } }}
                    exit={{ opacity: 0, transition: { duration: 0.15 } }}
                  >
                  {/* -- Dashboard View: Modern Glassmorphism Material Cards Grid -- */}
                  <div className="material-dashboard">
                    <div className="material-dashboard-header">
                      <span className="material-dashboard-title">Real-time Content Matching</span>
                      <Tooltip content="Add New Material" position="left">
                        <button
                          type="button"
                          className="zyro-add-material-btn no-drag"
                          onClick={() => setShowKbAddForm(true)}
                        >
                          <svg
                            className="zyro-add-material-svg"
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                          >
                            <path
                              d="M12 22C17.5 22 22 17.5 22 12C22 6.5 17.5 2 12 2C6.5 2 2 6.5 2 12C2 17.5 6.5 22 12 22Z"
                              strokeWidth="1.8"
                            />
                            <path d="M8 12H16" strokeWidth="2" strokeLinecap="round" />
                            <path d="M12 16V8" strokeWidth="2" strokeLinecap="round" />
                          </svg>
                        </button>
                      </Tooltip>
                    </div>

                    <div className="material-grid">
                      {/* Default Card: None / General AI Mode */}
                      <div
                        className={`material-card ${activeKbId === '' ? 'active' : ''}`}
                        onClick={() => {
                          setActiveKbId('')
                          saveData({ activeKbId: '' })
                        }}
                      >
                        <div>
                          <div className="material-card-header">
                            <h4 className="material-card-title">General AI Mode</h4>
                            <span className={`material-card-badge ${activeKbId === '' ? 'active' : 'default'}`}>
                              {activeKbId === '' ? 'Active' : 'Default'}
                            </span>
                          </div>
                          <p className="material-card-body">Standard interview assistant mode using general knowledge & candidate resume.</p>
                        </div>
                        <div className="material-card-footer">
                          <span className="material-card-meta">Full AI Capability</span>
                          {activeKbId === '' && (
                            <span style={{ fontSize: '11px', color: '#8b5cf6', fontWeight: 600 }}>Selected</span>
                          )}
                        </div>
                      </div>

                      {/* Custom Saved Knowledge Base Cards */}
                      {kbs.map((kb) => {
                        const isActive = activeKbId === kb.id
                        return (
                          <div
                            key={kb.id}
                            className={`material-card ${isActive ? 'active' : ''}`}
                            onClick={() => {
                              setActiveKbId(kb.id)
                              saveData({ activeKbId: kb.id })
                            }}
                          >
                            <div>
                              <div className="material-card-header">
                                <h4 className="material-card-title">{kb.title}</h4>
                                <span className={`material-card-badge ${isActive ? 'active' : 'default'}`}>
                                  {isActive ? 'Active' : 'Ready'}
                                </span>
                              </div>
                              <p className="material-card-body">On-device vector indexed material for real-time interview lookup.</p>
                            </div>
                            <div className="material-card-footer">
                              <span className="material-card-meta">Local Vector Storage</span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {isActive && (
                                  <span style={{ fontSize: '11px', color: '#8b5cf6', fontWeight: 600 }}>Selected</span>
                                )}
                                <Tooltip content="Delete Material" position="left">
                                  <button
                                    className="material-card-delete"
                                    onClick={(e) => handleDeleteKb(kb.id, e)}
                                  >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M18 6 6 18M6 6l12 12" />
                                    </svg>
                                  </button>
                                </Tooltip>
                              </div>
                            </div>
                          </div>
                        )
                      })}
                      {/* Empty State Add Card if No Custom Material Added */}
                      {kbs.length === 0 && (
                        <div
                          className="material-card"
                          style={{ borderStyle: 'dashed', background: 'rgba(255, 255, 255, 0.01)', justifyContent: 'center', alignItems: 'center', textAlign: 'center', padding: '12px' }}
                          onClick={() => setShowKbAddForm(true)}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
                            <div className="zyro-add-material-btn" style={{ pointerEvents: 'none' }}>
                              <svg className="zyro-add-material-svg" style={{ width: 32, height: 32 }} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                                <path d="M12 22C17.5 22 22 17.5 22 12C22 6.5 17.5 2 12 2C6.5 2 2 6.5 2 12C2 17.5 6.5 22 12 22Z" strokeWidth="1.8" />
                                <path d="M8 12H16" strokeWidth="2" strokeLinecap="round" />
                                <path d="M12 16V8" strokeWidth="2" strokeLinecap="round" />
                              </svg>
                            </div>
                            <h4 style={{ fontSize: '11.5px', fontWeight: 600, color: '#f1f5f9', margin: 0 }}>Add Material</h4>
                            <p style={{ fontSize: '10px', color: '#64748b', margin: 0, lineHeight: 1.3 }}>Cheat sheets, notes & QA docs</p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                  </motion.div>
                )}
                </AnimatePresence>

                {error && <div className="error-modern" style={{ marginTop: '12px' }}>{error}</div>}
              </div>
            )}

            {step === 3 && (
              <div className="setup-step fade-in">
                <FinalCheck
                  name={name}
                  role={role}
                  company={company}
                  resumeName={resumes.find((r) => r.id === selectedResumeId)?.name ?? null}
                  resumeChars={resumes.find((r) => r.id === selectedResumeId)?.text.length ?? null}
                  materialTitle={kbs.find((k) => k.id === activeKbId)?.title ?? null}
                  aiSource={aiSource}
                  ownConnected={[chatgptStatus, claudeStatus, geminiStatus, glmStatus].filter((s) => s === 'connected').length}
                  ownLocked={!hasByokAccess}
                  languages={responseLanguages.map((c) => languageLabel(c))}
                  codingLanguage={codingLanguage}
                  autoAnswer={autoAnswer}
                  onEdit={(target) => setStep(target)}
                />
                {error && <div className="error-modern">{error}</div>}
              </div>
            )}

            {(step as any) === 'ai_source' && (
              <div className="setup-step fade-in">
                <AiSourcePanel
                  source={aiSource}
                  locked={!hasByokAccess}
                  statuses={{ chatgpt: chatgptStatus, claude: claudeStatus, gemini: geminiStatus, glm: glmStatus }}
                  loadingProvider={providerLoading}
                  onSelectSource={(mode) => {
                    if (mode === 'own_account' && !hasByokAccess) {
                      setShowByokPaywall(true)
                      return
                    }
                    setAiSource(mode)
                    localStorage.setItem('zyro_ai_source', mode)
                  }}
                  onConnect={connectProvider}
                  onDisconnect={disconnectProviderAccount}
                  onOpenExternal={(url) => window.api.openExternal(url)}
                />
              </div>
            )}

            {ownAccountSessionWarning && (
              <div className="ai-warning-modal-backdrop">
                <div className="ai-warning-modal-card">
                  <div className="ai-warning-modal-header">
                    <div className="ai-warning-icon-box">
                      <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="currentColor" viewBox="0 0 256 256">
                        <path d="M236.8,188.09,149.35,36.22h0a24.76,24.76,0,0,0-42.7,0L19.2,188.09a23.51,23.51,0,0,0,0,23.72A24.35,24.35,0,0,0,40.55,224h174.9a24.35,24.35,0,0,0,21.33-12.19A23.51,23.51,0,0,0,236.8,188.09ZM120,104a8,8,0,0,1,16,0v40a8,8,0,0,1-16,0Zm8,88a12,12,0,1,1,12-12A12,12,0,0,1,128,192Z" />
                      </svg>
                    </div>
                    <div>
                      <div className="ai-warning-title">Own Account Disconnected</div>
                      <span style={{ fontSize: '11px', color: '#94a3b8' }}>Session verification required</span>
                    </div>
                  </div>
                  <p className="ai-warning-body-text">{ownAccountSessionWarning}</p>
                  <div className="ai-warning-info-pill">
                    <svg width="14" height="14" fill="#a78bfa" viewBox="0 0 256 256">
                      <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z" />
                    </svg>
                    <span>Sessions stay valid for ~30 days. Reconnect or switch to Zyro Gateway.</span>
                  </div>
                  <div className="ai-warning-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setOwnAccountSessionWarning(null)
                        setStep('ai_source' as any)
                      }}
                      className="ai-warning-btn-primary"
                    >
                      Go to AI Source Setup
                    </button>
                    <button
                      type="button"
                      onClick={() => setOwnAccountSessionWarning(null)}
                      className="ai-warning-btn-dismiss"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showByokPaywall && (
              <div className="paywall-overlay fade-in" onClick={() => setShowByokPaywall(false)}>
                <div className="paywall-card glass-modal" style={{ maxWidth: '450px' }} onClick={e => e.stopPropagation()}>
                  <button className="paywall-close" onClick={() => setShowByokPaywall(false)}>×</button>

                  <div className="paywall-badge-pill" style={{ background: 'rgba(139,92,246,0.15)', color: '#c4b5fd', border: '1px solid rgba(139,92,246,0.3)' }}>
                    <span className="paywall-dot" style={{ background: '#a78bfa', boxShadow: '0 0 8px #a78bfa' }} />
                    <span>Premium Feature</span>
                  </div>

                  <h3 className="paywall-title">Unlock Own Accounts</h3>
                  <p className="paywall-sub" style={{ fontSize: '13px', lineHeight: '1.5' }}>
                    Connect your own ChatGPT, Claude, Gemini, or GLM to bypass Zyro limits completely.
                  </p>

                  <div className="paywall-features-grid" style={{ marginBottom: '20px' }}>
                    <div className="paywall-feat">🚀 Zero rate limits from Zyro</div>
                    <div className="paywall-feat">🧠 Works with Free &amp; Paid accounts</div>
                    <div className="paywall-feat">⚡ Works with or without credits</div>
                    <div className="paywall-feat">🔒 100% Direct &amp; Private connection</div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '20px' }}>
                    <div style={{ padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', transition: 'all 0.2s ease' }}>
                      <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px', fontWeight: 600 }}>1 Month Pass</div>
                      <div style={{ fontSize: '20px', color: '#fff', fontWeight: 700, fontFamily: 'monospace' }}>₹100</div>
                      <div style={{ fontSize: '10px', color: '#64748b', marginTop: '4px' }}>No commitment</div>
                    </div>

                    <div style={{ padding: '12px', borderRadius: '12px', background: 'linear-gradient(135deg, rgba(139,92,246,0.15), rgba(99,102,241,0.1))', border: '1.5px solid rgba(139,92,246,0.5)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', transition: 'all 0.2s ease', position: 'relative' }}>
                      <div style={{ position: 'absolute', top: '-8px', background: 'linear-gradient(90deg, #8b5cf6, #3b82f6)', padding: '2px 8px', borderRadius: '8px', fontSize: '9px', fontWeight: 800, color: '#fff', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Recommended</div>
                      <div style={{ fontSize: '12px', color: '#c4b5fd', marginBottom: '4px', fontWeight: 600 }}>Autopay · Save ₹20</div>
                      <div style={{ fontSize: '20px', color: '#fff', fontWeight: 700, fontFamily: 'monospace' }}>₹80<span style={{ fontSize: '12px', color: '#94a3b8' }}>/mo</span></div>
                      <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '4px' }}>Renews monthly · cancel anytime</div>
                    </div>
                  </div>

                  <button
                    className="paywall-action-btn"
                    style={{ background: 'linear-gradient(90deg, #8b5cf6, #3b82f6)' }}
                    onClick={() => {
                      window.api.openExternal('https://www.zyro-ai.in/dashboard/billing?plan=byok')
                    }}
                  >
                    <span>Proceed to Pay</span>
                    <svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z"/></svg>
                  </button>
                  <div style={{ textAlign: 'center', marginTop: '12px', fontSize: '11px', color: '#64748b' }}>
                    Already paid?{' '}
                    <span
                      style={{ color: '#8b5cf6', cursor: byokRefreshing ? 'default' : 'pointer', textDecoration: 'underline' }}
                      onClick={() => { if (!byokRefreshing) void refreshByokStatus() }}
                    >
                      {byokRefreshing ? 'Checking…' : 'Refresh Status'}
                    </span>
                    {byokStillLocked && !byokRefreshing && (
                      <div style={{ marginTop: '6px', color: '#94a3b8' }}>
                        Not active yet — if you just paid, give it a few seconds. This unlocks on its own.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {showSessionInUse && (
              <div className="ai-warning-modal-backdrop" onClick={() => setShowSessionInUse(false)}>
                <div className="ai-warning-modal-card" onClick={(e) => e.stopPropagation()}>
                  <div className="ai-warning-modal-header">
                    <div className="ai-warning-icon-box">
                      <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="currentColor" viewBox="0 0 256 256">
                        <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm-8-80V80a8,8,0,0,1,16,0v56a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,172Z" />
                      </svg>
                    </div>
                    <div>
                      <div className="ai-warning-title">Unlimited plan already in use</div>
                      <span style={{ fontSize: '11px', color: '#94a3b8' }}>One live session at a time</span>
                    </div>
                  </div>
                  <p className="ai-warning-body-text">
                    Your Unlimited plan is running a session on another device. End that session first, then start here.
                    If that device crashed or went offline, this frees up on its own within about 3 minutes.
                  </p>
                  <div className="ai-warning-actions">
                    <button type="button" onClick={() => setShowSessionInUse(false)} className="ai-warning-btn-primary">
                      OK
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showByokUnlocked && (
              <div className="ai-warning-modal-backdrop" onClick={() => setShowByokUnlocked(false)}>
                <div className="ai-warning-modal-card" onClick={(e) => e.stopPropagation()}>
                  <div className="ai-warning-modal-header">
                    <div className="ai-warning-icon-box" style={{ background: 'rgba(34,197,94,0.15)', color: '#4ade80' }}>
                      <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="currentColor" viewBox="0 0 256 256">
                        <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm45.66,85.66-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32Z" />
                      </svg>
                    </div>
                    <div>
                      <div className="ai-warning-title">Own Account Unlocked</div>
                      <span style={{ fontSize: '11px', color: '#94a3b8' }}>Payment received</span>
                    </div>
                  </div>
                  <p className="ai-warning-body-text">
                    You can now use your own ChatGPT, Claude, Gemini or GLM accounts. Own Account sessions don&apos;t use credits and have no time limit.
                  </p>
                  <div className="ai-warning-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setShowByokUnlocked(false)
                        setAiSource('own_account')
                        localStorage.setItem('zyro_ai_source', 'own_account')
                      }}
                      className="ai-warning-btn-primary"
                    >
                      Use Own Account
                    </button>
                    <button type="button" onClick={() => setShowByokUnlocked(false)} className="ai-warning-btn-dismiss">
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showPaywall && (
              <div className="paywall-overlay fade-in">
                <div className="paywall-card glass-modal">
                  <button className="paywall-close" onClick={() => setShowPaywall(false)}>×</button>

                  <div className="paywall-badge-pill">
                    <span className="paywall-dot" />
                    <span>0 Sessions Left</span>
                  </div>

                  <h3 className="paywall-title">Refill Sessions</h3>
                  <p className="paywall-sub">Get more sessions to start live AI interviews.</p>

                  <div className="paywall-features-grid">
                    <div className="paywall-feat">⚡ Real-time AI</div>
                    <div className="paywall-feat">👻 100% Stealth</div>
                    <div className="paywall-feat">📚 Local RAG</div>
                    <div className="paywall-feat">🌐 Hindi & English</div>
                  </div>

                  <button
                    className="paywall-action-btn"
                    onClick={() =>
                      window.api.openExternal('https://www.zyro-ai.in/dashboard/billing')
                    }
                  >
                    <span>Get Sessions</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  </button>

                  <button className="paywall-dismiss-btn" onClick={() => setShowPaywall(false)}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}

          </div>

          <footer className="content-footer-enhanced">
            <div className="footer-btn-row">
              {(step !== 1 || profileStep > 0) && (
                <button
                  type="button"
                  className="secondary-btn footer-nav-btn footer-back-btn"
                  onClick={() => {
                    if (step === 1) goToProfileStep((profileStep - 1) as ProfileStep)
                    else if (step === 2) setStep(1)
                    else if (step === 'knowledge_base') setStep(2)
                    else if ((step as any) === 'ai_source') setStep('knowledge_base')
                    else if (step === 3) setStep('ai_source' as any)
                  }}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                    <path d="M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z" />
                  </svg>
                  <span>Back</span>
                </button>
              )}

              <button
                type="button"
                className={`primary-action-btn shimmer-btn footer-nav-btn footer-next-btn ${step === 3 ? 'success' : ''}`}
                disabled={step === 1 && !canAdvanceProfile}
                onClick={() => {
                  if (step === 1) {
                    advanceProfile()
                  } else if (step === 2) {
                    setStep('knowledge_base')
                  } else if (step === 'knowledge_base') {
                    setStep('ai_source' as any)
                  } else if ((step as any) === 'ai_source') {
                    setStep(3)
                  } else if (step === 3) {
                    handleStartInterview()
                  }
                }}
              >
                <div className="btn-shine" />
                <span>
                  {step === 1 && (profileStep === LAST_PROFILE_STEP ? 'Continue to Resume Library' : 'Next')}
                  {step === 2 && 'Next'}
                  {step === 'knowledge_base' && 'Next'}
                  {(step as any) === 'ai_source' && 'Next'}
                  {step === 3 && 'Start Interview'}
                </span>
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
                </svg>
              </button>
            </div>
          </footer>
        </section>
      </div>
    </div>
  )
}
