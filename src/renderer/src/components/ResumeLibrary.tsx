import React, { useEffect, useId, useRef, useState } from 'react'
import {
  buildPreview,
  formatAdded,
  formatChars,
  shortResumeId,
  type LibraryResume
} from './resumeLibraryModel'
import '../assets/resumeLibrary.css'

/**
 * Resume Library, "list + preview" layout: saved resumes on the left, the viewed
 * resume's details and extracted text on the right. "+ Add resume" swaps the right
 * side for the add form. Persistence and parsing stay in SetupPage.
 *
 * Two different states on purpose:
 *  - viewed: the resume shown on the right (local UI state);
 *  - active: the resume the AI uses as interview context (SetupPage's selectedResumeId).
 */

export type ResumeBusyStage = 'reading' | 'refining' | null

interface ResumeLibraryProps {
  resumes: LibraryResume[]
  activeId: string
  onSetActive: (id: string) => void
  onDelete: (id: string) => void
  pickedFile: { name: string; sizeLabel: string } | null
  onPickFile: () => void
  onDropFile: (file: File) => void
  onClearFile: () => void
  onParse: () => void
  busy: ResumeBusyStage
  manualTitle: string
  manualText: string
  onManualTitleChange: (v: string) => void
  onManualTextChange: (v: string) => void
  onSaveManual: () => void
  notice: string
  onDismissNotice: () => void
  error: string
  onDismissError: () => void
}

const Icon = {
  doc: (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </svg>
  ),
  plus: (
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
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  upload: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 15V4M7 9l5-5 5 5M5 20h14" />
    </svg>
  ),
  text: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M5 6h14M5 10h14M5 14h9M5 18h6" />
    </svg>
  ),
  info: (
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
      <path d="M12 11v5M12 7.5v.01" />
    </svg>
  ),
  warn: (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v4M12 17.5v.01" />
    </svg>
  ),
  err: (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5v.01" />
    </svg>
  ),
  x: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  ),
  search: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  )
}

function Banner({
  kind,
  text,
  onDismiss
}: {
  kind: 'warn' | 'error'
  text: string
  onDismiss: () => void
}): React.ReactElement {
  return (
    <div className={`rl-banner ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {kind === 'error' ? Icon.err : Icon.warn}
      <p className="rl-one" title={text}>
        {text}
      </p>
      <button
        type="button"
        className="rl-banner-x"
        data-hint="Dismiss"
        data-hint-pos="left"
        aria-label="Dismiss message"
        onClick={onDismiss}
      >
        {Icon.x}
      </button>
    </div>
  )
}

/** Read-only extracted text with search. Keyed by resume id so search resets per resume. */
function TextPreview({ resume }: { resume: LibraryResume }): React.ReactElement {
  const uid = useId()
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const { lines, matches } = buildPreview(resume.text, query)
  const cur = matches ? Math.min(current, matches - 1) : 0

  useEffect(() => {
    bodyRef.current?.querySelector('mark.cur')?.scrollIntoView({ block: 'nearest' })
  }, [cur, query])

  const step = (dir: 1 | -1): void => {
    if (matches) setCurrent((cur + dir + matches) % matches)
  }

  return (
    <section className="rl-viewer" aria-labelledby={`${uid}-h`}>
      <div className="rl-viewer-bar">
        <h3 id={`${uid}-h`}>Extracted text</h3>
        <span className="rl-count">{formatChars(resume.text.length)}</span>
        <span className="rl-match" aria-live="polite">
          {query.trim() ? (matches ? `${cur + 1} of ${matches}` : 'No matches') : ''}
        </span>
        {/* Search icon sits at the input's right edge (replacing the old ↑/↓ buttons).
            Clicking it jumps to the next match; Enter / Shift+Enter also step. */}
        <div className="rl-search">
          <label className="rl-sr" htmlFor={`${uid}-q`}>
            Search in resume text
          </label>
          <input
            ref={inputRef}
            id={`${uid}-q`}
            type="search"
            placeholder="Search in text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCurrent(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <button
            type="button"
            className="rl-search-btn"
            aria-label={matches ? 'Next match' : 'Search'}
            title={matches ? 'Next match (Enter)' : 'Search'}
            onClick={() => (matches ? step(1) : inputRef.current?.focus())}
          >
            {Icon.search}
          </button>
        </div>
      </div>
      <div
        className="rl-viewer-body"
        ref={bodyRef}
        tabIndex={0}
        role="document"
        aria-label={`Extracted text of ${resume.name}`}
      >
        {lines.map((line, i) => {
          const content = line.segments.map((s, j) => {
            const text = s.bold ? <strong>{s.text}</strong> : s.text
            return s.match < 0 ? (
              <React.Fragment key={j}>{text}</React.Fragment>
            ) : (
              <mark key={j} className={s.match === cur ? 'cur' : undefined}>
                {text}
              </mark>
            )
          })
          if (line.kind === 'heading')
            return (
              <h4 key={i} className="rl-p-h">
                {content}
              </h4>
            )
          if (line.kind === 'blank') return <div key={i} className="rl-p-gap" aria-hidden="true" />
          return (
            <p key={i} className={line.kind === 'bullet' ? 'rl-p-li' : 'rl-p'}>
              {content}
            </p>
          )
        })}
      </div>
    </section>
  )
}

export default function ResumeLibrary(props: ResumeLibraryProps): React.ReactElement {
  const {
    resumes,
    activeId,
    onSetActive,
    onDelete,
    pickedFile,
    onPickFile,
    onDropFile,
    onClearFile,
    onParse,
    busy,
    manualTitle,
    manualText,
    onManualTitleChange,
    onManualTextChange,
    onSaveManual,
    notice,
    onDismissNotice,
    error,
    onDismissError
  } = props
  const uid = useId()
  const id = (s: string): string => `${uid}-${s}`
  const [viewedId, setViewedId] = useState(activeId)
  const [adding, setAdding] = useState(false)
  const [addTab, setAddTab] = useState<'pdf' | 'text'>('pdf')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const listRef = useRef<HTMLUListElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const pdfTabRef = useRef<HTMLButtonElement>(null)
  const textTabRef = useRef<HTMLButtonElement>(null)

  // A newly saved resume (list grew) is shown right away and closes the add form.
  // This is React's "adjust state while rendering" pattern, not an effect.
  const [prevCount, setPrevCount] = useState(resumes.length)
  if (resumes.length !== prevCount) {
    setPrevCount(resumes.length)
    if (resumes.length > prevCount) {
      setViewedId(resumes[resumes.length - 1].id)
      setAdding(false)
    }
  }

  const viewed =
    resumes.find((r) => r.id === viewedId) ??
    resumes.find((r) => r.id === activeId) ??
    resumes[0] ??
    null
  const showAdd = adding || resumes.length === 0
  const isBusy = busy !== null
  const active = resumes.find((r) => r.id === activeId) ?? null

  useEffect(() => {
    if (confirmId) cancelRef.current?.focus()
  }, [confirmId])

  const focusItem = (rid: string): void => {
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-rid="${rid}"]`)?.focus()
    )
  }

  const onListKeyDown = (
    e: React.KeyboardEvent<HTMLLIElement>,
    idx: number,
    r: LibraryResume
  ): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next =
        resumes[Math.max(0, Math.min(resumes.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))]
      setViewedId(next.id)
      setAdding(false)
      focusItem(next.id)
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      const next = e.key === 'Home' ? resumes[0] : resumes[resumes.length - 1]
      setViewedId(next.id)
      setAdding(false)
      focusItem(next.id)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setViewedId(r.id)
      setAdding(false)
      onSetActive(r.id)
    } else if (e.key === 'Delete') {
      e.preventDefault()
      setViewedId(r.id)
      setAdding(false)
      setConfirmId(r.id)
    }
  }

  const confirmDelete = (rid: string): void => {
    const idx = resumes.findIndex((r) => r.id === rid)
    const neighbour = resumes[idx + 1] ?? resumes[idx - 1]
    setConfirmId(null)
    onDelete(rid)
    if (neighbour) {
      setViewedId(neighbour.id)
      focusItem(neighbour.id)
    }
  }

  const selectTab = (t: 'pdf' | 'text', focus = false): void => {
    setAddTab(t)
    if (focus) (t === 'pdf' ? pdfTabRef : textTabRef).current?.focus()
  }

  const canSaveText = manualTitle.trim() !== '' && manualText.trim() !== '' && !isBusy
  const stageLabel =
    busy === 'reading' ? 'Reading PDF…' : busy === 'refining' ? 'Refining with AI…' : ''

  return (
    <div className="rl">
      {(notice || error) && (
        <div className="rl-banners" aria-live="polite">
          {notice && <Banner kind="warn" text={notice} onDismiss={onDismissNotice} />}
          {error && <Banner kind="error" text={error} onDismiss={onDismissError} />}
        </div>
      )}

      <div className="rl-layout">
        {/* ---------- left: saved resumes ---------- */}
        <section className="rl-card rl-left" aria-labelledby={id('saved-h')}>
          <div className="rl-left-head">
            <h2 id={id('saved-h')}>Saved resumes</h2>
            <span className="rl-badge-count" aria-label={`${resumes.length} resumes`}>
              {resumes.length}
            </span>
          </div>
          <button
            type="button"
            className="rl-add-btn"
            data-hint="Upload a PDF or paste text"
            data-hint-pos="bottom"
            aria-pressed={showAdd}
            disabled={resumes.length === 0}
            onClick={() => {
              setAdding(true)
              setConfirmId(null)
            }}
          >
            {Icon.plus}
            Add resume
          </button>

          {resumes.length === 0 ? (
            <div className="rl-list-empty">
              <span className="rl-empty-ico">{Icon.doc}</span>
              <p>No resumes yet. Upload a PDF or paste text to get started.</p>
            </div>
          ) : (
            <ul
              className="rl-list"
              ref={listRef}
              role="listbox"
              aria-labelledby={id('saved-h')}
              aria-describedby={id('list-hint')}
            >
              {resumes.map((r, idx) => {
                const isViewed = !showAdd && viewed?.id === r.id
                const isActive = r.id === activeId
                const meta = `ID ${shortResumeId(r.id)} · ${formatChars(r.text.length)}`
                return (
                  <li
                    key={r.id}
                    data-rid={r.id}
                    role="option"
                    aria-selected={isViewed}
                    tabIndex={(viewed?.id ?? resumes[0].id) === r.id ? 0 : -1}
                    className={`rl-item ${isActive ? 'is-active' : ''}`}
                    title={r.name}
                    onClick={() => {
                      setViewedId(r.id)
                      setAdding(false)
                      setConfirmId(null)
                    }}
                    onKeyDown={(e) => onListKeyDown(e, idx, r)}
                  >
                    <span className="rl-doc">{Icon.doc}</span>
                    <span className="rl-item-text">
                      <span className="rl-nm rl-one">{r.name}</span>
                      <span className="rl-mt rl-one">{meta}</span>
                    </span>
                    {isActive && (
                      <span
                        className="rl-dot-active"
                        role="img"
                        aria-label="Active for AI answers"
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <p className="rl-left-foot rl-one" id={id('list-hint')}>
            <span className="rl-dot-active" aria-hidden="true" />
            <span className="rl-one">Green dot = active resume</span>
          </p>
        </section>

        {/* ---------- right: add form or details ---------- */}
        {showAdd ? (
          <section className="rl-card rl-right" aria-labelledby={id('add-h')}>
            <div className="rl-add-head">
              <h2 id={id('add-h')}>Add resume</h2>
              <span className="rl-sub rl-one" title="Upload a PDF or paste the text yourself.">
                Upload a PDF or paste the text yourself.
              </span>
              {resumes.length > 0 && (
                <button
                  type="button"
                  className="rl-btn rl-btn-ghost"
                  disabled={isBusy}
                  onClick={() => setAdding(false)}
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="rl-add-body">
              <div className="rl-seg" role="tablist" aria-label="Add resume method">
                <button
                  type="button"
                  role="tab"
                  ref={pdfTabRef}
                  id={id('tab-pdf')}
                  aria-controls={id('pane-pdf')}
                  aria-selected={addTab === 'pdf'}
                  tabIndex={addTab === 'pdf' ? 0 : -1}
                  onClick={() => selectTab('pdf')}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault()
                      selectTab('text', true)
                    }
                  }}
                >
                  {Icon.upload}
                  Upload PDF
                </button>
                <button
                  type="button"
                  role="tab"
                  ref={textTabRef}
                  id={id('tab-text')}
                  aria-controls={id('pane-text')}
                  aria-selected={addTab === 'text'}
                  tabIndex={addTab === 'text' ? 0 : -1}
                  onClick={() => selectTab('text')}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault()
                      selectTab('pdf', true)
                    }
                  }}
                >
                  {Icon.text}
                  Paste text
                </button>
              </div>

              {addTab === 'pdf' ? (
                <div
                  className="rl-pane"
                  id={id('pane-pdf')}
                  role="tabpanel"
                  aria-labelledby={id('tab-pdf')}
                >
                  {pickedFile ? (
                    <div className="rl-file">
                      <span className="rl-fi" aria-hidden="true">
                        PDF
                      </span>
                      <div className="rl-grow">
                        <div className="rl-nm rl-one" title={pickedFile.name}>
                          {pickedFile.name}
                        </div>
                        <div className="rl-mt rl-one">
                          {pickedFile.sizeLabel} · {stageLabel || 'Ready to parse'}
                        </div>
                        {isBusy && (
                          <div className="rl-progress" aria-hidden="true">
                            <i style={{ width: busy === 'reading' ? '35%' : '80%' }} />
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="rl-icon-btn"
                        aria-label="Remove selected file"
                        data-hint="Remove file"
                        data-hint-pos="left"
                        disabled={isBusy}
                        onClick={onClearFile}
                      >
                        {Icon.x}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={`rl-drop ${dragging ? 'drag' : ''}`}
                      aria-describedby={id('drop-hint')}
                      onClick={onPickFile}
                      onDragOver={(e) => {
                        e.preventDefault()
                        setDragging(true)
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault()
                        setDragging(false)
                        const f = e.dataTransfer.files[0]
                        if (f) onDropFile(f)
                      }}
                    >
                      <span className="rl-drop-ico">{Icon.upload}</span>
                      <b>Select PDF Resume</b>
                      <small id={id('drop-hint')}>Click to browse or drop a .pdf file here</small>
                    </button>
                  )}
                  <div className="rl-add-actions">
                    <button
                      type="button"
                      className="rl-btn rl-btn-primary"
                      disabled={!pickedFile || isBusy}
                      onClick={onParse}
                    >
                      {isBusy ? (
                        <>
                          <span className="rl-spin" aria-hidden="true" />
                          {stageLabel}
                        </>
                      ) : (
                        'Parse & Save'
                      )}
                    </button>
                    <p
                      className="rl-hint rl-one"
                      title="Text is read on your device, then tidied by AI. Takes a few seconds."
                    >
                      Text is read on your device, then tidied by AI. Takes a few seconds.
                    </p>
                  </div>
                </div>
              ) : (
                <div
                  className="rl-pane"
                  id={id('pane-text')}
                  role="tabpanel"
                  aria-labelledby={id('tab-text')}
                >
                  <div className="rl-field">
                    <label className="rl-lbl" htmlFor={id('title')}>
                      Resume title
                      <span className="rl-req" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <input
                      id={id('title')}
                      className="rl-input"
                      type="text"
                      required
                      placeholder="e.g. Senior Frontend Resume (React & TS)"
                      value={manualTitle}
                      onChange={(e) => onManualTitleChange(e.target.value)}
                    />
                  </div>
                  <div className="rl-field rl-grow-field">
                    <div className="rl-lbl-row">
                      <label className="rl-lbl" htmlFor={id('text')}>
                        Resume text
                        <span className="rl-req" aria-hidden="true">
                          *
                        </span>
                      </label>
                      <span className="rl-count" aria-live="polite">
                        {formatChars(manualText.length)}
                      </span>
                    </div>
                    <textarea
                      id={id('text')}
                      className="rl-input rl-textarea"
                      required
                      placeholder="Paste your full resume here: experience, projects, skills, education…"
                      value={manualText}
                      onChange={(e) => onManualTextChange(e.target.value)}
                    />
                  </div>
                  <div className="rl-add-actions">
                    <button
                      type="button"
                      className="rl-btn rl-btn-primary"
                      disabled={!canSaveText}
                      onClick={onSaveManual}
                    >
                      {busy === 'refining' ? (
                        <>
                          <span className="rl-spin" aria-hidden="true" />
                          Refining with AI…
                        </>
                      ) : (
                        'Save & Add to Library'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        ) : (
          viewed && (
            <section className="rl-card rl-right" aria-labelledby={id('det-h')}>
              <div className="rl-det-head">
                <span className="rl-big-doc">{Icon.doc}</span>
                <div className="rl-det-title">
                  <h2 className="rl-one" id={id('det-h')} title={viewed.name}>
                    {viewed.name}
                  </h2>
                  <div className="rl-mt rl-one">
                    {[
                      `ID ${shortResumeId(viewed.id)}`,
                      formatChars(viewed.text.length),
                      formatAdded(viewed.id)
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <div className="rl-det-actions">
                  {viewed.id === activeId ? (
                    // Hint on a wrapper: the pill's ::before is its green dot.
                    <span data-hint="AI uses this resume in the interview" data-hint-pos="left">
                      <span className="rl-pill-active">Active</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="rl-btn rl-btn-primary"
                      data-hint="AI will use this resume in the interview"
                      data-hint-pos="left"
                      onClick={() => onSetActive(viewed.id)}
                    >
                      Set as active
                    </button>
                  )}
                  {/* Same look as the window close button in the header (ov-action-btn close). */}
                  <button
                    type="button"
                    className="ov-action-btn close"
                    aria-label={`Delete ${viewed.name}`}
                    data-hint="Delete resume"
                    data-hint-pos="left"
                    onClick={() => setConfirmId(viewed.id)}
                  >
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
                      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                    </svg>
                  </button>
                </div>
              </div>

              {confirmId === viewed.id ? (
                <div className="rl-confirm" role="alertdialog" aria-label="Confirm delete">
                  <p className="rl-one" title="Delete? This also removes it from on-device search.">
                    Delete “{viewed.name}”? This also removes it from on-device search.
                  </p>
                  <button
                    type="button"
                    ref={cancelRef}
                    className="rl-btn rl-btn-ghost"
                    onKeyDown={(e) => e.key === 'Escape' && setConfirmId(null)}
                    onClick={() => {
                      setConfirmId(null)
                      focusItem(viewed.id)
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="rl-btn rl-btn-danger"
                    onKeyDown={(e) => e.key === 'Escape' && setConfirmId(null)}
                    onClick={() => confirmDelete(viewed.id)}
                  >
                    Delete
                  </button>
                </div>
              ) : (
                viewed.id !== activeId && (
                  <p className="rl-helper rl-one off">
                    {Icon.info}
                    <span className="rl-one">
                      {active
                        ? `Not active. The AI is using “${active.name}”.`
                        : 'No active resume. Set one so the AI can use it.'}
                    </span>
                  </p>
                )
              )}

              <TextPreview key={viewed.id} resume={viewed} />
            </section>
          )
        )}
      </div>
    </div>
  )
}
