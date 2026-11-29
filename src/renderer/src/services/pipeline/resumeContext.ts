// resumeContext.ts — what part of the résumé goes into an answer prompt.
//
// The prompt used to carry `resumeText.substring(0, 2500)`: roughly the first half
// page. On a 4-5 page résumé that meant older roles, most projects, education and
// certifications were simply invisible to the answer model. Now:
//   - a résumé that fits the budget is sent WHOLE;
//   - a longer one is sent as an OUTLINE of every heading (every company, role and
//     project, so the model always knows they exist) + the core profile sections +
//     the blocks most relevant to the current question, until the budget is used.

import { buildRetrievalQuery } from './retrievalQuery'

/** ~2k tokens. Most refined résumés (1-2 pages) fit whole under this. */
export const RESUME_CONTEXT_BUDGET = 8000
/** A single core block (summary / skills) never takes more than this. */
const CORE_BLOCK_MAX = 1500

interface Block {
  index: number
  heading: string
  level: number
  /** Top-level section this block belongs to, lowercased. */
  section: string
  text: string
}

const CORE_SECTION = /personal|contact|summary|objective|profile|skill|tech stack/
const EXPERIENCE_SECTION = /experience|employment|work history|career/

const STOP = new Set([
  'the', 'and', 'for', 'with', 'what', 'how', 'you', 'your', 'about', 'tell', 'can',
  'did', 'are', 'was', 'have', 'has', 'this', 'that', 'from', 'kya', 'hai', 'aap',
  'aapne', 'apne', 'kaise', 'mein', 'bare', 'baare', 'batao', 'bataiye', 'karo', 'ke'
])

/** "## Work", "### Acme — QA", "**Projects**", "4. **Education**" → heading info. */
function parseHeading(line: string): { text: string; level: number } | null {
  const md = /^(#{1,6})\s+(.+)$/.exec(line)
  if (md) return { text: md[2].trim(), level: md[1].length }
  const bold = /^(?:\d+\.\s*)?\*\*([^*]+)\*\*:?\s*(?:[—–-].*)?$/.exec(line)
  if (bold) return { text: bold[1].trim(), level: 2 }
  return null
}

function splitBlocks(resume: string): Block[] {
  const blocks: Block[] = []
  let current: Block = { index: 0, heading: '', level: 0, section: '', text: '' }
  let section = ''

  for (const line of resume.split('\n')) {
    const h = parseHeading(line.trim())
    if (h) {
      if (current.text.trim()) blocks.push(current)
      if (h.level <= 2) section = h.text.toLowerCase()
      current = { index: blocks.length, heading: h.text, level: h.level, section, text: line + '\n' }
    } else {
      current.text += line + '\n'
    }
  }
  if (current.text.trim()) blocks.push(current)
  return blocks.map((b, i) => ({ ...b, index: i, text: b.text.trimEnd() }))
}

function queryTokens(question: string): string[] {
  return [
    ...new Set(
      buildRetrievalQuery(question)
        .toLowerCase()
        .split(/[^\p{L}\p{N}+#.]+/u)
        .filter((t) => t.length >= 3 && !STOP.has(t))
    )
  ]
}

/**
 * The résumé text to embed in a prompt for this question. Never cuts a résumé that
 * fits the budget; for a longer one every heading is still listed in the outline.
 */
export function buildResumeContext(
  resumeText: string | undefined,
  question = '',
  budget = RESUME_CONTEXT_BUDGET
): string {
  const resume = (resumeText || '').trim()
  if (resume.length <= budget) return resume

  const blocks = splitBlocks(resume)
  const outline = blocks
    .filter((b) => b.heading)
    .map((b) => `${'  '.repeat(Math.max(0, b.level - 2))}- ${b.heading}`)
    .join('\n')
  const header = `RESUME OUTLINE (every section, role and project in the resume):\n${outline}\n\nRESUME DETAILS (most relevant parts for this question):\n`

  const tokens = queryTokens(question)
  const scored = blocks.map((b) => {
    const lower = b.text.toLowerCase()
    let score = 0
    for (const t of tokens) if (lower.includes(t)) score += 1
    // A heading match ("Infosys", "Payment Gateway project") is a stronger signal.
    for (const t of tokens) if (b.heading.toLowerCase().includes(t)) score += 2
    if (EXPERIENCE_SECTION.test(b.section)) score += 0.5
    return { b, score }
  })

  let remaining = budget - header.length
  const chosen = new Map<number, string>()
  const take = (b: Block, maxLen = Infinity): void => {
    if (chosen.has(b.index) || remaining <= 200) return
    const limit = Math.min(maxLen, remaining)
    const text = b.text.length > limit ? `${b.text.slice(0, limit).trimEnd()} …` : b.text
    chosen.set(b.index, text)
    remaining -= text.length + 2
  }

  // 1. Core profile (who the candidate is) — always, but each capped.
  for (const { b } of scored) if (CORE_SECTION.test(b.section) || !b.section) take(b, CORE_BLOCK_MAX)
  // 2. Everything else by relevance; whole blocks first, then a slice of the next best.
  const ranked = scored
    .filter(({ b }) => !chosen.has(b.index))
    .sort((x, y) => y.score - x.score || x.b.index - y.b.index)
  for (const { b } of ranked) {
    if (b.text.length + 2 <= remaining) take(b)
  }
  for (const { b } of ranked) take(b)

  const details = [...chosen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, text]) => text)
    .join('\n\n')
  return header + details
}
