/** Pure helpers for the Resume Library screen (ResumeLibrary.tsx). */

export interface LibraryResume {
  id: string
  name: string
  text: string
}

/** Short ID shown to users: the last 4 characters of the stored id. */
export function shortResumeId(id: string): string {
  return id.slice(-4)
}

export function formatChars(n: number): string {
  return `${n.toLocaleString('en-US')} chars`
}

/**
 * Resume ids are `Date.now()` strings, so they double as the "added" time.
 * Returns "Added today" / "Added yesterday" / "Added Nov 12" (or "" when the id
 * is not a timestamp).
 */
export function formatAdded(id: string, now: Date = new Date()): string {
  const ms = Number(id)
  if (!Number.isFinite(ms) || ms < 1_000_000_000_000) return ''
  const added = new Date(ms)
  const startOfDay = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOfDay(now) - startOfDay(added)) / 86_400_000)
  if (days <= 0) return 'Added today'
  if (days === 1) return 'Added yesterday'
  const sameYear = added.getFullYear() === now.getFullYear()
  return `Added ${added.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  })}`
}

export interface TextSegment {
  text: string
  /** Index of this match among all matches, or -1 for plain text. */
  match: number
  /** Text was wrapped in Markdown `**bold**` (markers removed). */
  bold: boolean
}

export type PreviewLineKind = 'heading' | 'bullet' | 'text' | 'blank'

export interface PreviewLine {
  kind: PreviewLineKind
  segments: TextSegment[]
}

/** Splits a line on `**…**` into plain / bold runs, dropping the markers. */
function boldRuns(line: string): { text: string; bold: boolean }[] {
  const runs: { text: string; bold: boolean }[] = []
  const re = /\*\*(.+?)\*\*/g
  let from = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    if (m.index > from) runs.push({ text: line.slice(from, m.index), bold: false })
    runs.push({ text: m[1], bold: true })
    from = m.index + m[0].length
  }
  if (from < line.length) runs.push({ text: line.slice(from), bold: false })
  return runs
}

/**
 * Turns resume text (light Markdown) into display lines: `#` headings and `-`/`*`
 * bullets lose their markers, `**bold**` becomes bold runs, and each run is cut
 * around case-insensitive matches of `query`. Match indexes run across the whole text.
 */
export function buildPreview(
  text: string,
  query: string
): { lines: PreviewLine[]; matches: number } {
  const q = query.trim().toLowerCase()
  let matches = 0
  const lines = text.split('\n').map((raw): PreviewLine => {
    let kind: PreviewLineKind = 'text'
    let line = raw
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(raw)
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(raw)
    if (raw.trim() === '') kind = 'blank'
    else if (heading) {
      kind = 'heading'
      line = heading[1].replace(/^\*\*(.*)\*\*$/, '$1')
    } else if (bullet) {
      kind = 'bullet'
      line = bullet[1]
    }
    const segments: TextSegment[] = []
    for (const run of boldRuns(line)) {
      if (!q) {
        segments.push({ text: run.text, match: -1, bold: run.bold })
        continue
      }
      const lower = run.text.toLowerCase()
      let from = 0
      let at = lower.indexOf(q, from)
      while (at !== -1) {
        if (at > from) segments.push({ text: run.text.slice(from, at), match: -1, bold: run.bold })
        segments.push({ text: run.text.slice(at, at + q.length), match: matches++, bold: run.bold })
        from = at + q.length
        at = lower.indexOf(q, from)
      }
      if (from < run.text.length)
        segments.push({ text: run.text.slice(from), match: -1, bold: run.bold })
    }
    return { kind, segments }
  })
  return { lines, matches }
}
