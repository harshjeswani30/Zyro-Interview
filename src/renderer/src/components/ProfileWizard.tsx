import React, { useEffect, useId, useRef, useState } from 'react'
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
import { languageLabel, type LanguageCode } from '../services/pipeline/languagePolicy'
import {
  MAX_RESPONSE_LANGUAGES,
  PROFILE_STEPS,
  canOpenProfileStep,
  isProfileStepValid,
  type ProfilePatch,
  type ProfileStep,
  type ProfileValues
} from './profileWizardModel'
import '../assets/profileWizard.css'

/**
 * Profile Setup as a 4-step wizard: one question group per screen.
 * State lives in SetupPage (it owns persistence); this component only renders the
 * current step and reports edits through `onChange`.
 */

interface Option {
  id: string
  name: string
  tag?: string
}

interface ProfileWizardProps {
  step: ProfileStep
  direction: 1 | -1
  values: ProfileValues
  languageOptions: ReadonlyArray<Option>
  codingOptions: ReadonlyArray<Option>
  onChange: (patch: ProfilePatch) => void
  onGoTo: (step: ProfileStep) => void
  /** Enter pressed on a valid step. */
  onAdvance: () => void
}

const CheckIcon = ({ size = 14 }: { size?: number }): React.ReactElement => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
)

const ErrorIcon = (): React.ReactElement => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16.5v.01" />
  </svg>
)

export default function ProfileWizard({
  step,
  direction,
  values,
  languageOptions,
  codingOptions,
  onChange,
  onGoTo,
  onAdvance
}: ProfileWizardProps): React.ReactElement {
  const uid = useId()
  const id = (s: string): string => `${uid}-${s}`
  const reduceMotion = useReducedMotion()
  const slide = reduceMotion ? 0 : 18 * direction
  const titleRef = useRef<HTMLHeadingElement>(null)
  const firstRender = useRef(true)
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const touch = (key: string): void => setTouched((t) => (t[key] ? t : { ...t, [key]: true }))

  // Move focus to the new question after a step change (not on first mount, so the
  // page doesn't steal focus when it opens).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    titleRef.current?.focus({ preventScroll: true })
  }, [step])

  const nameErr = touched.name && values.name.trim() === ''
  const roleErr = touched.role && values.role.trim() === ''
  // "How long?" is the field people miss, and it only shows on the last step: flag it
  // as soon as it is visible and empty instead of waiting for a blur.
  const durationErr =
    step === 3 &&
    values.experienceLevel === 'experienced' &&
    values.experienceDuration.trim() === ''

  const langCount = values.responseLanguages.length
  const atCap = langCount >= MAX_RESPONSE_LANGUAGES
  const [l1, l2] = values.responseLanguages.map((c) => languageLabel(c))
  // Kept to ONE line (the hint is also clamped in CSS): short wording for both modes.
  const langHint = l2
    ? `Replies in ${l1} or ${l2}, matching the interviewer. Others fall back to English.`
    : `Replies in ${l1 ?? 'English'}. Other languages fall back to English. Pick up to 2.`

  const toggleLanguage = (code: LanguageCode): void => {
    const selected = values.responseLanguages.includes(code)
    if (selected) {
      if (langCount === 1) return // keep at least one
      onChange({ responseLanguages: values.responseLanguages.filter((c) => c !== code) })
    } else {
      if (atCap) return
      onChange({ responseLanguages: [...values.responseLanguages, code] })
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    const t = e.target as HTMLElement
    if (t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON') return
    e.preventDefault()
    if (isProfileStepValid(step, values)) onAdvance()
    else if (step === 0) touch('name')
    else if (step === 1) touch('role')
  }

  const meta = PROFILE_STEPS[step]

  return (
    <div className="pw" onKeyDown={handleKeyDown}>
      <nav className="pw-prog" aria-label="Profile setup progress">
        <ol>
          {PROFILE_STEPS.map((s, i) => {
            const idx = i as ProfileStep
            const isCurrent = idx === step
            const isDone =
              !isCurrent && isProfileStepValid(idx, values) && canOpenProfileStep(idx, values)
            const canOpen = !isCurrent && canOpenProfileStep(idx, values)
            return (
              <li
                key={s.title}
                className={`${isCurrent ? 'current' : ''} ${isDone ? 'done' : ''}`}
                data-hint={
                  isCurrent
                    ? undefined
                    : canOpen
                      ? `Go to ${s.title}`
                      : 'Finish the earlier steps first'
                }
                data-hint-pos="bottom"
              >
                <span className="pw-bar" aria-hidden="true" />
                <button
                  type="button"
                  disabled={!canOpen}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() => onGoTo(idx)}
                >
                  {isDone && <CheckIcon size={13} />}
                  <span className="pw-sr">Step {i + 1}: </span>
                  {s.title}
                  {isDone && <span className="pw-sr"> (completed)</span>}
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      <p className="pw-sr" aria-live="polite">
        Step {step + 1} of {PROFILE_STEPS.length}: {meta.title}
      </p>

      <div className="pw-stage">
        <AnimatePresence mode="wait" initial={false}>
          <motion.section
            key={step}
            className="pw-card"
            initial={{ opacity: 0, x: slide }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -slide }}
            transition={{ duration: reduceMotion ? 0 : 0.15, ease: 'easeOut' }}
            aria-labelledby={id('q')}
          >
            <header className="pw-card-head">
              <p className="pw-eyebrow" aria-hidden="true">
                Step {step + 1} of {PROFILE_STEPS.length} · {meta.title}
              </p>
              <h2 className="pw-q" id={id('q')} ref={titleRef} tabIndex={-1}>
                {meta.question}
              </h2>
              <p className="pw-help">{meta.help}</p>
            </header>

            {step === 0 && (
              <div className={`pw-field ${nameErr ? 'invalid' : ''}`}>
                <label className="pw-lbl" htmlFor={id('name')}>
                  Your full name
                  <span className="pw-req" aria-hidden="true">
                    *
                  </span>
                </label>
                <input
                  id={id('name')}
                  className={`pw-input ${values.name.trim() ? 'is-filled' : ''}`}
                  type="text"
                  autoComplete="name"
                  placeholder="e.g. Rahul Sharma"
                  value={values.name}
                  required
                  aria-invalid={nameErr || undefined}
                  aria-describedby={nameErr ? id('name-err') : undefined}
                  onChange={(e) => onChange({ name: e.target.value })}
                  onBlur={() => touch('name')}
                />
                {nameErr && (
                  <p className="pw-err" id={id('name-err')}>
                    <ErrorIcon />
                    Enter your full name.
                  </p>
                )}
              </div>
            )}

            {step === 1 && (
              <div className="pw-row">
                <div className={`pw-field ${roleErr ? 'invalid' : ''}`}>
                  <label className="pw-lbl" htmlFor={id('role')}>
                    Applying for role
                    <span className="pw-req" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id={id('role')}
                    className={`pw-input ${values.role.trim() ? 'is-filled' : ''}`}
                    type="text"
                    placeholder="e.g. Software Engineer"
                    value={values.role}
                    required
                    aria-invalid={roleErr || undefined}
                    aria-describedby={roleErr ? id('role-err') : undefined}
                    onChange={(e) => onChange({ role: e.target.value })}
                    onBlur={() => touch('role')}
                  />
                  {roleErr && (
                    <p className="pw-err" id={id('role-err')}>
                      <ErrorIcon />
                      Enter the role you&apos;re applying for.
                    </p>
                  )}
                </div>
                <div className="pw-field">
                  <label className="pw-lbl" htmlFor={id('company')}>
                    Company you&apos;re interviewing with <span className="pw-opt">(optional)</span>
                  </label>
                  <input
                    id={id('company')}
                    className={`pw-input ${values.company.trim() ? 'is-filled' : ''}`}
                    type="text"
                    placeholder="e.g. Google"
                    value={values.company}
                    onChange={(e) => onChange({ company: e.target.value })}
                  />
                </div>
              </div>
            )}

            {step === 2 && (
              <>
                <div className="pw-aa">
                  <div className="pw-aa-text">
                    <div className="pw-aa-title">
                      <label htmlFor={id('auto')}>Auto-Answer Mode</label>
                      <span className="pw-beta" data-hint="New feature, still being tested">
                        BETA
                      </span>
                    </div>
                    <p id={id('auto-desc')}>
                      AI operates continuously, automatically answering every 5 seconds.
                    </p>
                  </div>
                  <input
                    id={id('auto')}
                    className="pw-switch"
                    type="checkbox"
                    role="switch"
                    checked={values.autoAnswer}
                    aria-describedby={id('auto-desc')}
                    onChange={(e) => onChange({ autoAnswer: e.target.checked })}
                  />
                </div>

                <div
                  className="pw-field pw-block"
                  role="group"
                  aria-labelledby={id('lang-lbl')}
                  aria-describedby={id('lang-hint')}
                >
                  <div className="pw-lang-head">
                    <span className="pw-lbl" id={id('lang-lbl')}>
                      Answer language(s)
                      <span className="pw-req" aria-hidden="true">
                        *
                      </span>
                    </span>
                    <span className="pw-count">
                      {langCount} of {MAX_RESPONSE_LANGUAGES} selected
                    </span>
                    <span
                      className="pw-mode"
                      aria-live="polite"
                      data-hint={
                        langCount === 2
                          ? 'Replies in the language the interviewer uses'
                          : 'Always replies in this one language'
                      }
                      data-hint-pos="left"
                    >
                      {langCount === 2 ? 'Dual mode' : 'Single mode'}
                    </span>
                  </div>
                  {/* The hint lives on a wrapper: the one-line <p> clips its own overflow. */}
                  <div data-hint={langHint}>
                    <p className="pw-hint pw-oneline" id={id('lang-hint')}>
                      {langHint}
                    </p>
                  </div>
                  <div className="pw-chips">
                    {languageOptions.map((opt) => {
                      const code = opt.id as LanguageCode
                      const selected = values.responseLanguages.includes(code)
                      const blocked = !selected && atCap
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className="pw-chip"
                          aria-pressed={selected}
                          aria-disabled={blocked || undefined}
                          data-hint={
                            blocked ? 'Max 2 languages. Remove one to swap.' : opt.tag || undefined
                          }
                          onClick={() => toggleLanguage(code)}
                        >
                          {selected && <CheckIcon />}
                          <span className="pw-chip-text">
                            <span>{opt.name}</span>
                            {opt.tag && <small>{opt.tag}</small>}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <fieldset className="pw-field pw-block" aria-describedby={id('code-hint')}>
                  <legend className="pw-lbl">
                    Preferred coding language
                    <span className="pw-req" aria-hidden="true">
                      *
                    </span>
                  </legend>
                  <p className="pw-hint pw-oneline" id={id('code-hint')}>
                    Code answers use this language unless the interviewer asks for another.
                  </p>
                  <div className="pw-chips pw-chips-code">
                    {codingOptions.map((opt) => (
                      <label
                        key={opt.id}
                        className="pw-radio-chip"
                        data-hint={opt.tag || undefined}
                      >
                        <input
                          type="radio"
                          name={id('coding')}
                          value={opt.id}
                          checked={values.codingLanguage === opt.id}
                          onChange={() => onChange({ codingLanguage: opt.id })}
                        />
                        <span className="pw-chip">
                          {values.codingLanguage === opt.id && <CheckIcon />}
                          {opt.name}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>
            )}

            {step === 3 && (
              <>
                <fieldset className="pw-field pw-section" aria-describedby={id('exp-hint')}>
                  <legend className="pw-lbl">
                    Experience level
                    <span className="pw-req" aria-hidden="true">
                      *
                    </span>
                  </legend>
                  <p className="pw-hint pw-oneline" id={id('exp-hint')}>
                    Zyro never claims more experience than you set here.
                  </p>
                  <div className="pw-exp">
                    {(
                      [
                        { v: 'fresher', t: 'Fresher', d: 'No full-time job yet' },
                        { v: 'experienced', t: 'Experienced', d: 'I have worked before' }
                      ] as const
                    ).map((o) => (
                      <label key={o.v} className="pw-exp-card">
                        <input
                          type="radio"
                          name={id('exp')}
                          value={o.v}
                          checked={values.experienceLevel === o.v}
                          onChange={() => onChange({ experienceLevel: o.v })}
                        />
                        <span className="pw-exp-body">
                          <b>{o.t}</b>
                          <span>{o.d}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                {values.experienceLevel === 'experienced' && (
                  <div className="pw-exp-extra pw-block pw-row pw-row-wide">
                    <div className={`pw-field ${durationErr ? 'invalid' : ''}`}>
                      <label className="pw-lbl" htmlFor={id('duration')}>
                        How long?
                        <span className="pw-req" aria-hidden="true">
                          *
                        </span>
                      </label>
                      <input
                        id={id('duration')}
                        className={`pw-input pw-input-short ${values.experienceDuration.trim() ? 'is-filled' : ''}`}
                        type="text"
                        placeholder="e.g. 6 months, 1 year, 2.5 years"
                        value={values.experienceDuration}
                        required
                        aria-invalid={durationErr || undefined}
                        aria-describedby={durationErr ? id('duration-err') : undefined}
                        onChange={(e) => onChange({ experienceDuration: e.target.value })}
                      />
                      {durationErr && (
                        <p className="pw-err" id={id('duration-err')}>
                          <ErrorIcon />
                          Enter how long you&apos;ve worked, e.g. 2.5 years.
                        </p>
                      )}
                    </div>
                    <div className="pw-field">
                      <label className="pw-lbl" htmlFor={id('history')}>
                        Past work details <span className="pw-opt">(optional)</span>
                      </label>
                      <textarea
                        id={id('history')}
                        className={`pw-input pw-textarea ${values.workHistory.trim() ? 'is-filled' : ''}`}
                        rows={3}
                        placeholder="e.g. Worked at TechCorp as a React developer for 1 year, built an e-commerce platform."
                        value={values.workHistory}
                        aria-describedby={id('history-hint')}
                        onChange={(e) => onChange({ workHistory: e.target.value })}
                      />
                      <div data-hint="If you leave this blank, Zyro only mentions how long you've worked.">
                        <p className="pw-hint pw-oneline" id={id('history-hint')}>
                          If blank, Zyro only mentions how long you&apos;ve worked.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </motion.section>
        </AnimatePresence>
      </div>
    </div>
  )
}
