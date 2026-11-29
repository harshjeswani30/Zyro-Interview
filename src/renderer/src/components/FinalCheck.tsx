import React, { useEffect, useId, useRef, useState } from 'react'
import { motion, useReducedMotion, type Variants } from 'framer-motion'
import '../assets/finalCheck.css'

/**
 * Final Check step: a summary of the whole setup (each tile jumps back to its step)
 * and the keyboard shortcuts that work during the interview. Pressing a shortcut on
 * this page lights up its tile, so users can try the keys before going live.
 *
 * Two accents only: purple (actions, keys, "needs a look") and green (ready / OK).
 */

export type FinalCheckTarget = 1 | 2 | 'knowledge_base' | 'ai_source'

interface FinalCheckProps {
  name: string
  role: string
  company: string
  resumeName: string | null
  resumeChars: number | null
  materialTitle: string | null
  aiSource: 'gateway' | 'own_account'
  ownConnected: number
  ownLocked: boolean
  languages: string[]
  codingLanguage: string
  autoAnswer: boolean
  onEdit: (target: FinalCheckTarget) => void
}

interface Row {
  key: string
  label: string
  value: string
  detail: string
  ok: boolean
  /** Shown instead of the detail when the row needs a look. */
  hint?: string
  target: FinalCheckTarget
  icon: React.ReactNode
}

const Icon = ({ d }: { d: string }): React.ReactElement => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
)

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

interface Shortcut {
  id: string
  keys: string[]
  title: string
  desc: string
  /** Does this keydown match the shortcut? (used for the "try it" highlight) */
  match: (e: KeyboardEvent) => boolean
}

const ctrlShift = (e: KeyboardEvent): boolean => (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
const ctrlOnly = (e: KeyboardEvent): boolean => (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey

// The shortcuts that are actually registered (see globalShortcut in src/main/index.ts
// and the overlay's own key handler for text size). Keep this list in sync with them.
const SHORTCUTS: ReadonlyArray<Shortcut> = [
  {
    id: 'hide',
    keys: ['Ctrl', 'B'],
    title: 'Hide / show overlay',
    desc: 'Instantly hide Zyro from your screen.',
    match: (e) => ctrlOnly(e) && e.code === 'KeyB'
  },
  {
    id: 'protect',
    keys: ['Ctrl', 'N'],
    title: 'Screen-share protection',
    desc: 'Keep Zyro out of Zoom, Teams and Meet screen shares.',
    match: (e) => ctrlOnly(e) && e.code === 'KeyN'
  },
  {
    id: 'listen',
    keys: ['Ctrl', 'Shift', 'Space'],
    title: 'Listen on / off',
    desc: 'Start or stop listening to the interviewer.',
    match: (e) => ctrlShift(e) && e.code === 'Space'
  },
  {
    id: 'scan',
    keys: ['Ctrl', 'Shift', 'S'],
    title: 'Scan screen',
    desc: 'Read a coding question or MCQ from your screen.',
    match: (e) => ctrlShift(e) && e.code === 'KeyS'
  },
  {
    id: 'auto',
    keys: ['Ctrl', 'Shift', 'A'],
    title: 'Auto-answer on / off',
    desc: 'Switch between automatic and manual answers.',
    match: (e) => ctrlShift(e) && e.code === 'KeyA'
  },
  {
    id: 'min',
    keys: ['Ctrl', 'Shift', 'M'],
    title: 'Minimize overlay',
    desc: 'Shrink the overlay out of the way.',
    match: (e) => ctrlShift(e) && e.code === 'KeyM'
  },
  {
    id: 'clear',
    keys: ['Ctrl', 'Shift', 'Backspace'],
    title: 'Clear transcript',
    desc: 'Start fresh for the next question.',
    match: (e) => ctrlShift(e) && e.code === 'Backspace'
  },
  {
    id: 'scroll',
    keys: ['Ctrl', '↑ / ↓'],
    title: 'Scroll answer',
    desc: 'Read a long answer without the mouse.',
    match: (e) => ctrlOnly(e) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')
  },
  {
    id: 'history',
    keys: ['Ctrl', '← / →'],
    title: 'Previous / next answer',
    desc: 'Go back to an earlier answer.',
    match: (e) => ctrlOnly(e) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
  },
  {
    id: 'zoom',
    keys: ['Ctrl', '+ / −'],
    title: 'Text size',
    desc: 'Bigger or smaller answer text (click the overlay first).',
    match: (e) => ctrlOnly(e) && ['=', '+', '-', '_'].includes(e.key)
  }
]

const RING_R = 24
const RING_C = 2 * Math.PI * RING_R

export default function FinalCheck(p: FinalCheckProps): React.ReactElement {
  const reduceMotion = useReducedMotion()
  const uid = useId().replace(/:/g, '')
  const [pressed, setPressed] = useState<string | null>(null)
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // "Try it": light up the shortcut the user just pressed. Arrow keys are ignored
  // while typing in a field or moving focus inside a control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const hit = SHORTCUTS.find((s) => s.match(e))
      if (!hit) return
      setPressed(hit.id)
      if (pressTimer.current) clearTimeout(pressTimer.current)
      pressTimer.current = setTimeout(() => setPressed(null), 1100)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (pressTimer.current) clearTimeout(pressTimer.current)
    }
  }, [])

  const ownOk = p.aiSource === 'gateway' || (!p.ownLocked && p.ownConnected > 0)
  const rows: Row[] = [
    {
      key: 'profile',
      label: 'Profile',
      value: p.name.trim() || 'Name not set',
      detail: p.role.trim()
        ? `Applying for ${p.role.trim()}${p.company.trim() ? ` at ${p.company.trim()}` : ''}`
        : 'Role not set',
      ok: Boolean(p.name.trim() && p.role.trim()),
      hint: 'Add your name and the role you are applying for.',
      target: 1,
      icon: <Icon d="M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z" />
    },
    {
      key: 'resume',
      label: 'Resume',
      value: p.resumeName || 'No resume selected',
      detail:
        p.resumeChars !== null
          ? `${p.resumeChars.toLocaleString()} characters · used for answers`
          : 'Used for answers',
      ok: Boolean(p.resumeName),
      hint: 'Recommended: answers about your experience need a resume.',
      target: 2,
      icon: (
        <Icon d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />
      )
    },
    {
      key: 'content',
      label: 'Interview content',
      value: p.materialTitle || 'General AI mode',
      detail: p.materialTitle
        ? 'Matching parts are pulled into answers'
        : 'Answers from general knowledge and your resume',
      ok: true,
      target: 'knowledge_base',
      icon: (
        <Icon d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />
      )
    },
    {
      key: 'source',
      label: 'AI source',
      value: p.aiSource === 'gateway' ? 'Zyro AI Gateway' : 'Your own accounts',
      detail:
        p.aiSource === 'gateway'
          ? 'No setup required'
          : `${p.ownConnected} account${p.ownConnected === 1 ? '' : 's'} connected`,
      ok: ownOk,
      hint: p.ownLocked
        ? 'Own accounts are locked. Unlock them or use the Zyro AI Gateway.'
        : 'Connect at least one account, or switch to the Zyro AI Gateway.',
      target: 'ai_source',
      icon: <Icon d="M12 2l3 7h7l-5.5 4.5L18.5 21 12 16.5 5.5 21l2-7.5L2 9h7z" />
    },
    {
      key: 'answers',
      label: 'Answers',
      value: p.languages.join(' + ') || 'English',
      detail: `${p.codingLanguage || 'Python'} for code · Auto-answer ${p.autoAnswer ? 'on' : 'off'}`,
      ok: true,
      target: 1,
      icon: <Icon d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    }
  ]

  const readyCount = rows.filter((r) => r.ok).length
  const toReview = rows.filter((r) => !r.ok)
  const ready = toReview.length === 0

  // Staggered entrance: banner, then each tile.
  const list: Variants = {
    hidden: {},
    shown: { transition: { staggerChildren: reduceMotion ? 0 : 0.045 } }
  }
  const item: Variants = {
    hidden: { opacity: 0, y: reduceMotion ? 0 : 8 },
    shown: { opacity: 1, y: 0, transition: { duration: reduceMotion ? 0 : 0.24, ease: 'easeOut' } }
  }

  return (
    <motion.div className="fck" variants={list} initial="hidden" animate="shown">
      {/* ---- readiness ---- */}
      <motion.section
        variants={item}
        className={`fck-status ${ready ? 'ready' : 'review'}`}
        aria-live="polite"
      >
        {/* Progress ring: gradient arc fills to readyCount/total; when everything is
            ready the check mark draws itself and a soft ripple pulses outwards. */}
        <span className={`fck-ring ${ready ? 'is-ready' : ''}`} aria-hidden="true">
          {ready && !reduceMotion && (
            <>
              <span className="fck-ripple" />
              <span className="fck-ripple fck-ripple-2" />
            </>
          )}
          <svg width="56" height="56" viewBox="0 0 56 56">
            <defs>
              <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={ready ? '#86efac' : '#c4b5fd'} />
                <stop offset="100%" stopColor={ready ? '#16a34a' : '#7c3aed'} />
              </linearGradient>
            </defs>
            <circle className="fck-ring-core" cx="28" cy="28" r={RING_R - 5} />
            <circle className="fck-ring-track" cx="28" cy="28" r={RING_R} />
            <motion.circle
              className="fck-ring-fill"
              cx="28"
              cy="28"
              r={RING_R}
              stroke={`url(#${uid}-g)`}
              strokeDasharray={RING_C}
              initial={{ strokeDashoffset: RING_C }}
              animate={{ strokeDashoffset: RING_C * (1 - readyCount / rows.length) }}
              transition={{
                duration: reduceMotion ? 0 : 0.9,
                ease: [0.22, 1, 0.36, 1],
                delay: reduceMotion ? 0 : 0.15
              }}
            />
          </svg>
          <span className="fck-ring-label">
            {ready ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <motion.path
                  d="M5 12.5l4.5 4.5L19 7.5"
                  stroke="currentColor"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={{ pathLength: reduceMotion ? 1 : 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{
                    duration: reduceMotion ? 0 : 0.35,
                    ease: 'easeOut',
                    delay: reduceMotion ? 0 : 0.95
                  }}
                />
              </svg>
            ) : (
              <>
                <b>{readyCount}</b>
                <small>/{rows.length}</small>
              </>
            )}
          </span>
        </span>
        <div className="fck-status-text">
          <h3>{ready ? 'Ready to start' : 'Almost ready'}</h3>
          <p className="fck-oneline">
            {ready
              ? `All ${rows.length} checks passed. Start the interview when you are.`
              : `${readyCount} of ${rows.length} ready. Review ${toReview
                  .map((r) => r.label.toLowerCase())
                  .join(' and ')} below.`}
          </p>
        </div>
      </motion.section>

      {/* ---- summary ---- */}
      <motion.section variants={item} className="fck-card" aria-labelledby="fck-summary-h">
        <header className="fck-card-head">
          <h3 id="fck-summary-h">Your setup</h3>
          <span className="fck-muted">Click a tile to change it</span>
        </header>
        <motion.ul className="fck-rows" variants={list}>
          {rows.map((r) => (
            <motion.li key={r.key} variants={item}>
              <button
                type="button"
                className={`fck-row ${r.ok ? '' : 'review'}`}
                onClick={() => p.onEdit(r.target)}
                aria-label={`${r.label}: ${r.value}. ${r.ok ? 'Ready' : 'Needs a look'}. Edit`}
              >
                <span className="fck-row-icon">{r.icon}</span>
                <span className="fck-row-text">
                  <span className="fck-row-label">{r.label}</span>
                  <span className="fck-row-value fck-oneline" title={r.value}>
                    {r.value}
                  </span>
                  <span
                    className="fck-row-detail fck-oneline"
                    title={r.ok ? r.detail : r.hint || r.detail}
                  >
                    {r.ok ? r.detail : r.hint || r.detail}
                  </span>
                </span>
                <span className="fck-row-end">
                  <span className={`fck-dot ${r.ok ? 'ok' : 'review'}`} aria-hidden="true">
                    {r.ok && <CheckIcon size={10} />}
                  </span>
                  <span className="fck-edit" aria-hidden="true">
                    Edit
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M5 12h14M13 6l6 6-6 6" />
                    </svg>
                  </span>
                </span>
              </button>
            </motion.li>
          ))}
        </motion.ul>
      </motion.section>

      {/* ---- shortcuts ---- */}
      <motion.section variants={item} className="fck-card" aria-labelledby="fck-keys-h">
        <header className="fck-card-head">
          <h3 id="fck-keys-h">Keyboard shortcuts</h3>
          <span className="fck-try">
            <span className="fck-try-dot" aria-hidden="true" />
            Try it: press a shortcut
          </span>
        </header>
        <motion.ul className="fck-keys" variants={list}>
          {SHORTCUTS.map((s) => (
            <motion.li
              key={s.id}
              variants={item}
              className={`fck-key-row ${pressed === s.id ? 'pressed' : ''}`}
            >
              <span className="fck-caps" aria-label={s.keys.join(' + ')}>
                {s.keys.map((k, i) => (
                  <kbd key={i}>{k}</kbd>
                ))}
              </span>
              <span className="fck-key-text">
                <b className="fck-oneline">{s.title}</b>
                <span className="fck-oneline" title={s.desc}>
                  {s.desc}
                </span>
              </span>
              {pressed === s.id && (
                <span className="fck-works" role="status">
                  <CheckIcon size={11} /> Pressed
                </span>
              )}
            </motion.li>
          ))}
        </motion.ul>
      </motion.section>
    </motion.div>
  )
}
