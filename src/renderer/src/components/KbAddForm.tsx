import React, { useEffect, useId, useRef } from 'react'
import { motion, useReducedMotion, type Variants } from 'framer-motion'
import '../assets/kbAddForm.css'

/**
 * "Add preparation material" form on the Interview Content step.
 *
 * Opens from the "+" button: the panel slides in from the right edge to the centre,
 * then its contents fade in one after another. State and saving stay in SetupPage;
 * this component only renders the form and reports edits.
 */

interface KbAddFormProps {
  title: string
  content: string
  loading: boolean
  /** Titles already in the library: saving the same title replaces that material. */
  existingTitles: ReadonlyArray<string>
  onTitleChange: (v: string) => void
  onContentChange: (v: string) => void
  onClear: () => void
  onCancel: () => void
  onSave: () => void
}

const EASE = [0.22, 1, 0.36, 1] as const

export default function KbAddForm({
  title,
  content,
  loading,
  existingTitles,
  onTitleChange,
  onContentChange,
  onClear,
  onCancel,
  onSave
}: KbAddFormProps): React.ReactElement {
  const uid = useId()
  const id = (s: string): string => `${uid}-${s}`
  const reduceMotion = useReducedMotion()
  const titleRef = useRef<HTMLInputElement>(null)

  const canSave = !loading && title.trim() !== '' && content.trim() !== ''
  const replaces = existingTitles.some(
    (t) => t.trim().toLowerCase() === title.trim().toLowerCase() && title.trim() !== ''
  )

  const chars = content.length
  const words = content.trim() ? content.trim().split(/\s+/).length : 0
  const sections = content.trim() ? content.split(/\n\s*\n/).filter((p) => p.trim()).length : 0

  // Focus the title once the panel has arrived (not mid-slide, which looks jumpy).
  useEffect(() => {
    const t = setTimeout(
      () => titleRef.current?.focus({ preventScroll: true }),
      reduceMotion ? 0 : 380
    )
    return () => clearTimeout(t)
  }, [reduceMotion])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' && !loading) {
      e.preventDefault()
      onCancel()
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSave) {
      e.preventDefault()
      onSave()
    }
  }

  // Panel: right edge → centre. Children: staggered fade-up once the panel has landed.
  const panel: Variants = {
    hidden: { x: reduceMotion ? 0 : '110%', opacity: reduceMotion ? 0 : 1 },
    shown: {
      x: 0,
      opacity: 1,
      transition: {
        duration: reduceMotion ? 0 : 0.42,
        ease: EASE,
        when: 'beforeChildren',
        staggerChildren: reduceMotion ? 0 : 0.06
      }
    },
    exit: {
      x: reduceMotion ? 0 : '110%',
      opacity: reduceMotion ? 0 : 1,
      transition: { duration: reduceMotion ? 0 : 0.3, ease: [0.4, 0, 1, 1] }
    }
  }
  const item: Variants = {
    hidden: { opacity: 0, y: reduceMotion ? 0 : 8 },
    shown: { opacity: 1, y: 0, transition: { duration: reduceMotion ? 0 : 0.22, ease: 'easeOut' } }
  }

  return (
    <motion.div
      className="kaf"
      role="region"
      aria-labelledby={id('h')}
      variants={panel}
      initial="hidden"
      animate="shown"
      exit="exit"
      onKeyDown={handleKeyDown}
    >
      <motion.header className="kaf-head" variants={item}>
        <span className="kaf-icon" aria-hidden="true">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5M12 12v6M9 15h6" />
          </svg>
        </span>
        <div className="kaf-head-text">
          <h3 id={id('h')}>Add preparation material</h3>
          <p>Notes, cheat sheets and Q&amp;A that Zyro matches during live answers.</p>
        </div>
        <button
          type="button"
          className="kaf-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onCancel}
          disabled={loading}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </motion.header>

      <motion.div className="kaf-field" variants={item}>
        <label className="kaf-lbl" htmlFor={id('title')}>
          Title / topic
          <span className="kaf-req" aria-hidden="true">
            *
          </span>
        </label>
        <input
          ref={titleRef}
          id={id('title')}
          className="kaf-input"
          type="text"
          placeholder="e.g. Google System Design, Behavioral Q&A, Cheat sheet"
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          disabled={loading}
          aria-describedby={id('title-hint')}
        />
        <p className={`kaf-hint kaf-oneline ${replaces ? 'warn' : ''}`} id={id('title-hint')}>
          {replaces
            ? `A material named "${title.trim()}" already exists and will be replaced.`
            : 'A short name you will recognise, shown in your library.'}
        </p>
      </motion.div>

      <motion.div className="kaf-field kaf-grow" variants={item}>
        <div className="kaf-lbl-row">
          <label className="kaf-lbl" htmlFor={id('content')}>
            Content
            <span className="kaf-req" aria-hidden="true">
              *
            </span>
          </label>
          <span className={`kaf-stats ${chars ? 'on' : ''}`} aria-live="polite">
            {chars.toLocaleString()} chars · {words.toLocaleString()} words · {sections}{' '}
            {sections === 1 ? 'section' : 'sections'}
          </span>
        </div>
        <textarea
          id={id('content')}
          className="kaf-input kaf-textarea"
          placeholder="Paste interview Q&A, notes, documentation, code snippets or cheat sheets…"
          value={content}
          onChange={(e) => onContentChange(e.target.value)}
          disabled={loading}
          aria-describedby={id('content-hint')}
        />
        <p
          className="kaf-hint kaf-oneline"
          id={id('content-hint')}
          title="One topic per paragraph with a clear heading (e.g. 'Greatest weakness:') matches best. Separate paragraphs with a blank line."
        >
          Tip: one topic per paragraph with a clear heading, e.g. &quot;Greatest weakness:&quot;.
        </p>
      </motion.div>

      <motion.div className="kaf-note" variants={item}>
        <svg
          width="14"
          height="14"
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
        <span className="kaf-oneline">
          Indexed on this device. Matching parts are pulled into answers in any language.
        </span>
      </motion.div>

      <motion.footer className="kaf-actions" variants={item}>
        <button
          type="button"
          className="kaf-btn kaf-ghost"
          onClick={onClear}
          disabled={loading || (!title && !content)}
        >
          Clear
        </button>
        <span className="kaf-spacer" />
        <span className="kaf-kbd" aria-hidden="true">
          Ctrl + Enter to save
        </span>
        <button
          type="button"
          className="kaf-btn kaf-secondary"
          onClick={onCancel}
          disabled={loading}
        >
          Cancel
        </button>
        <button type="button" className="kaf-btn kaf-primary" onClick={onSave} disabled={!canSave}>
          {loading ? (
            <>
              <svg
                className="kaf-spin"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
              Indexing on device…
            </>
          ) : (
            <>
              <svg
                width="15"
                height="15"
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
              Save &amp; index
            </>
          )}
        </button>
      </motion.footer>
    </motion.div>
  )
}
