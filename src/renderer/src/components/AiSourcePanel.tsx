import React, { useId, useState } from 'react'
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
// White OpenAI mark (transparent PNG) for the dark tiles on this page.
import openaiWhiteLogo from '../assets/logos/openai-white.png'
import glmWhiteLogo from '../assets/logos/glm-white.png'
import claudeLogo from '../assets/logos/claude.png'
import geminiLogo from '../assets/logos/gemini.webp'
import ZyroMascot from './ZyroMascot'
import '../assets/aiSourcePanel.css'

/**
 * AI Source step: choose the Zyro gateway or the user's own ChatGPT / Claude /
 * Gemini / GLM accounts, and link those accounts.
 *
 * Only two accent colours: purple (selection, actions) and green (connected / OK).
 * Everything else is neutral grey. State and the login IPC calls stay in SetupPage.
 */

export type AiSourceMode = 'gateway' | 'own_account'
export type ProviderId = 'chatgpt' | 'claude' | 'gemini' | 'glm'
export type ProviderStatus = 'checking' | 'connected' | 'disconnected' | 'expired'

interface AiSourcePanelProps {
  source: AiSourceMode
  /** Own accounts need the BYOK unlock; selecting it while locked opens the paywall. */
  locked: boolean
  statuses: Record<ProviderId, ProviderStatus>
  loadingProvider: ProviderId | null
  onSelectSource: (mode: AiSourceMode) => void
  onConnect: (p: ProviderId) => void
  onDisconnect: (p: ProviderId) => void
  onOpenExternal: (url: string) => void
}

interface ProviderInfo {
  id: ProviderId
  name: string
  models: string
  sub: string
  url: string
  host: string
  validity: string
  steps: [string, string, string]
  logo: React.ReactNode
}

const Img = ({ src, alt }: { src: string; alt: string }): React.ReactElement => (
  <img src={src} alt={alt} draggable={false} />
)

// Order = failover order used when answering (see requestAnswer in aiService).
//
// `models` = what a FREE account gets on the provider's own site (set 2026-11-28).
// These change often; re-check before a release:
// - ChatGPT: help.openai.com ChatGPT release notes (Oct 7, 2026): "Free and Go use GPT-6 Luna".
// - Claude "Sonnet 5", Gemini "3.8 Flash", GLM "5.3 + 5.3-Flash": product owner's call.
//   The official pages checked that day did not name these versions: claude.com/pricing
//   says only "Sonnet + Haiku", gemini.google/subscriptions says "Auto model selection",
//   and chat.z.ai's page title says "powered by GLM-5.3-Flash".
const PROVIDERS: ReadonlyArray<ProviderInfo> = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    models: 'Free: GPT-6 Luna',
    sub: 'Works with free and Plus accounts.',
    url: 'https://chatgpt.com',
    host: 'chatgpt.com',
    validity: '~30 days',
    steps: [
      'Click Connect to open a secure ChatGPT login window.',
      'Sign in to your OpenAI account (free or Plus).',
      'Your session is encrypted on this device. No password is stored.'
    ],
    logo: <Img src={openaiWhiteLogo} alt="" />
  },
  {
    id: 'claude',
    name: 'Claude',
    models: 'Free: Sonnet 5',
    sub: 'Works with free and Pro accounts.',
    url: 'https://claude.ai',
    host: 'claude.ai',
    validity: '~30 days',
    steps: [
      'Click Connect to open a secure Claude login window.',
      'Sign in to your Anthropic account (free or Pro).',
      'Cookies stay on this device and refresh automatically.'
    ],
    logo: <Img src={claudeLogo} alt="" />
  },
  {
    id: 'gemini',
    name: 'Gemini',
    models: 'Free: 3.8 Flash',
    sub: 'Works with standard Google accounts.',
    url: 'https://gemini.google.com',
    host: 'gemini.google.com',
    validity: '~1–7 days',
    steps: [
      'Click Connect to open a secure Gemini login window.',
      'Sign in with your Google account (free accounts work).',
      'Cookies stay on this device and refresh automatically.'
    ],
    logo: <Img src={geminiLogo} alt="" />
  },
  {
    id: 'glm',
    name: 'GLM',
    models: 'Free: GLM-5.3 · 5.3-Flash',
    sub: 'Works with free and paid Z.ai accounts.',
    url: 'https://chat.z.ai/',
    host: 'chat.z.ai',
    validity: '~7–30 days',
    steps: [
      'Click Connect to open Z.ai sign-in.',
      'Sign in with your Z.ai account (email or Google).',
      'Cookies stay on this device and refresh automatically.'
    ],
    logo: <Img src={glmWhiteLogo} alt="" />
  }
]

const GATEWAY_MODELS: ReadonlyArray<{ name: string; role: string; logo: React.ReactNode }> = [
  {
    name: 'GLM 5.3',
    role: 'Fast logic and question breakdown',
    logo: <Img src={glmWhiteLogo} alt="" />
  },
  {
    name: 'GPT 5.5',
    role: 'DSA, data structures and system design',
    logo: <Img src={openaiWhiteLogo} alt="" />
  },
  {
    name: 'Claude Opus 4.8',
    role: 'Precise code and edge cases',
    logo: <Img src={claudeLogo} alt="" />
  },
  {
    name: 'Gemini 3.8 Flash',
    role: 'Screen reading and audio',
    logo: <Img src={geminiLogo} alt="" />
  }
]

const CheckIcon = ({ size = 12 }: { size?: number }): React.ReactElement => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
)
const Spinner = ({ size = 12 }: { size?: number }): React.ReactElement => (
  <svg
    className="asp-spin"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    aria-hidden="true"
  >
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
  </svg>
)
const LockIcon = ({ size = 13 }: { size?: number }): React.ReactElement => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
)
const Chevron = ({ open }: { open: boolean }): React.ReactElement => (
  <svg
    className={`asp-chev ${open ? 'open' : ''}`}
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
)

function StatusPill({ status }: { status: ProviderStatus }): React.ReactElement {
  if (status === 'connected')
    return (
      <span className="asp-pill ok">
        <CheckIcon size={11} /> Connected
      </span>
    )
  if (status === 'checking')
    return (
      <span className="asp-pill busy">
        <Spinner size={11} /> Checking…
      </span>
    )
  if (status === 'expired') return <span className="asp-pill muted">Session expired</span>
  return <span className="asp-pill muted">Not linked</span>
}

export default function AiSourcePanel({
  source,
  locked,
  statuses,
  loadingProvider,
  onSelectSource,
  onConnect,
  onDisconnect,
  onOpenExternal
}: AiSourcePanelProps): React.ReactElement {
  const uid = useId()
  const reduceMotion = useReducedMotion()
  const [open, setOpen] = useState<ProviderId | null>(null)

  const connectedCount = PROVIDERS.filter((p) => statuses[p.id] === 'connected').length
  const fade = {
    initial: { opacity: 0, y: reduceMotion ? 0 : 6 },
    animate: { opacity: 1, y: 0, transition: { duration: reduceMotion ? 0 : 0.2 } },
    exit: { opacity: 0, transition: { duration: reduceMotion ? 0 : 0.12 } }
  }

  return (
    <div className="asp">
      {/* ---- 1. Choose the source ---- */}
      <div className="asp-modes" role="radiogroup" aria-label="AI source">
        <button
          type="button"
          role="radio"
          aria-checked={source === 'gateway'}
          className={`asp-mode ${source === 'gateway' ? 'selected' : ''}`}
          onClick={() => onSelectSource('gateway')}
        >
          <span className="asp-mode-logo" aria-hidden="true">
            {/* Same white line mascot as the website footer. */}
            <ZyroMascot size={34} strokeColor="#FCF2E5" />
          </span>
          <span className="asp-badge asp-corner">Recommended</span>
          <span className="asp-mode-text">
            <span className="asp-mode-title">Zyro AI Gateway</span>
            <span className="asp-mode-sub" title="No setup. Works instantly with fast streaming.">
              No setup, works instantly.
            </span>
          </span>
          <span className="asp-radio" aria-hidden="true">
            {source === 'gateway' && <CheckIcon size={11} />}
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={source === 'own_account'}
          className={`asp-mode ${source === 'own_account' ? 'selected' : ''} ${locked ? 'locked' : ''}`}
          onClick={() => onSelectSource('own_account')}
        >
          <span className="asp-mode-logo asp-mode-logo-pair">
            <img src={openaiWhiteLogo} alt="" draggable={false} />
            <img src={claudeLogo} alt="" draggable={false} />
          </span>
          {locked ? (
            <span className="asp-badge asp-corner">
              <LockIcon size={10} /> Unlock
            </span>
          ) : connectedCount > 0 ? (
            <span className="asp-badge asp-corner ok">{connectedCount} connected</span>
          ) : null}
          <span className="asp-mode-text">
            <span className="asp-mode-title">Use your own accounts</span>
            <span
              className="asp-mode-sub"
              title="Answers come from your ChatGPT, Claude, Gemini or GLM."
            >
              Your ChatGPT, Claude, Gemini or GLM.
            </span>
          </span>
          <span className="asp-radio" aria-hidden="true">
            {source === 'own_account' && !locked && <CheckIcon size={11} />}
          </span>
        </button>
      </div>

      {/* ---- 2. Details for the chosen source ---- */}
      <AnimatePresence mode="wait" initial={false}>
        {source === 'gateway' ? (
          <motion.section key="gw" className="asp-card" aria-labelledby={`${uid}-gw`} {...fade}>
            <header className="asp-card-head">
              <div className="asp-card-head-text">
                <h3 id={`${uid}-gw`}>
                  <span className="asp-live" aria-hidden="true" /> Gateway active
                </h3>
                <p className="asp-oneline">
                  Each question is routed to the model best suited for it.
                </p>
              </div>
              <span className="asp-pill ok">
                <CheckIcon size={11} /> No setup required
              </span>
            </header>

            <ul className="asp-models">
              {GATEWAY_MODELS.map((m) => (
                <li key={m.name} className="asp-model">
                  <span className="asp-logo">{m.logo}</span>
                  <span className="asp-model-text">
                    <b>{m.name}</b>
                    <span className="asp-oneline">{m.role}</span>
                  </span>
                </li>
              ))}
            </ul>
          </motion.section>
        ) : (
          <motion.section key="own" className="asp-card" aria-labelledby={`${uid}-own`} {...fade}>
            <header className="asp-card-head">
              <div className="asp-card-head-text">
                <h3 id={`${uid}-own`}>Your accounts</h3>
                <p className="asp-oneline">
                  Zyro uses the first connected account, and moves to the next if it hits a limit.
                </p>
              </div>
              <span className={`asp-pill ${connectedCount ? 'ok' : 'muted'}`}>
                {connectedCount} of {PROVIDERS.length} connected
              </span>
            </header>

            <ul className="asp-providers">
              {PROVIDERS.map((p) => {
                const status = statuses[p.id]
                const busy = loadingProvider === p.id
                const isOpen = open === p.id
                const connected = status === 'connected'
                const bodyId = `${uid}-${p.id}-body`
                return (
                  <li
                    key={p.id}
                    className={`asp-prov ${connected ? 'connected' : ''} ${isOpen ? 'open' : ''}`}
                  >
                    <div className="asp-prov-row">
                      <button
                        type="button"
                        className="asp-prov-toggle"
                        aria-expanded={isOpen}
                        aria-controls={bodyId}
                        onClick={() => setOpen(isOpen ? null : p.id)}
                      >
                        <span className="asp-logo">{p.logo}</span>
                        <span className="asp-prov-text">
                          <span className="asp-prov-title">
                            <b>{p.name}</b>
                            <span className="asp-prov-models">{p.models}</span>
                          </span>
                          <span className="asp-oneline asp-prov-sub">{p.sub}</span>
                        </span>
                        <StatusPill status={status} />
                        <Chevron open={isOpen} />
                      </button>
                      <button
                        type="button"
                        className={`asp-btn ${connected ? 'asp-btn-ghost' : 'asp-btn-primary'}`}
                        disabled={busy}
                        onClick={() => onConnect(p.id)}
                      >
                        {busy ? (
                          <>
                            <Spinner size={13} /> Connecting…
                          </>
                        ) : connected ? (
                          'Reconnect'
                        ) : status === 'expired' ? (
                          'Reconnect'
                        ) : (
                          'Connect'
                        )}
                      </button>
                    </div>

                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <motion.div
                          id={bodyId}
                          className="asp-prov-body"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: reduceMotion ? 0 : 0.2, ease: 'easeOut' }}
                        >
                          <ol className="asp-steps">
                            {p.steps.map((s, i) => (
                              <li key={i}>
                                <span className="asp-step-num">{i + 1}</span>
                                <span className="asp-oneline" title={s}>
                                  {s}
                                </span>
                              </li>
                            ))}
                          </ol>
                          <div className="asp-prov-foot">
                            <button
                              type="button"
                              className="asp-link"
                              onClick={() => onOpenExternal(p.url)}
                            >
                              Open {p.host}
                              <svg
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                              </svg>
                            </button>
                            <span className="asp-muted">Session lasts {p.validity}</span>
                            <span className="asp-spacer" />
                            {connected && (
                              <button
                                type="button"
                                className="asp-btn asp-btn-danger"
                                onClick={() => onDisconnect(p.id)}
                              >
                                Disconnect
                              </button>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </li>
                )
              })}
            </ul>

            <ul className="asp-facts" aria-label="Privacy">
              <li>
                <LockIcon />{' '}
                <span className="asp-oneline">Sessions stay encrypted on this device</span>
              </li>
              <li>
                <CheckIcon size={13} />{' '}
                <span className="asp-oneline">Never sent to Zyro servers</span>
              </li>
              <li>
                <CheckIcon size={13} />{' '}
                <span className="asp-oneline">Checked before every interview</span>
              </li>
            </ul>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  )
}
