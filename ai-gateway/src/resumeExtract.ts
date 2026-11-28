// resumeExtract.ts — résumé extraction on Gemini 3.5 Flash-Lite (Groq gpt-oss fallback).
//
// Live interview answers stay on Groq gpt-oss-120b (/gateway/llm). Only résumé
// extraction moves here, for one reason: completeness. The old desktop path sent the
// first 8000 chars of a résumé through /gateway/llm, whose output was clamped to 1600
// tokens, so a 4-5 page résumé lost its later pages and its last sections. Gemini 3.5
// Flash-Lite takes ~1M input tokens and up to 65,536 output tokens, so nothing here is
// trimmed: the whole text goes in and the model's own output ceiling is the only cap.

export const RESUME_EXTRACT_MODEL = 'gemini-3.5-flash-lite'
const GEMINI_OPENAI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'
const GROQ_FALLBACK_MODEL = 'openai/gpt-oss-120b'

/** The model's own output ceiling — deliberately not a smaller, artificial limit. */
export const GEMINI_MAX_OUTPUT_TOKENS = 65536
/** gpt-oss-120b's completion ceiling on Groq, used only if Gemini is unavailable. */
const GROQ_FALLBACK_MAX_TOKENS = 32768

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type ChatOutcome =
  | { ok: true; content: string; finishReason: string }
  | { ok: false; status: number; body: string }

/**
 * One call to Gemini through its OpenAI-compatible endpoint. The request carries only
 * fields that endpoint accepts — it rejects presence/frequency penalties with a 400.
 */
export async function geminiChat(
  apiKey: string,
  opts: { messages: ChatMessage[]; temperature?: number; maxTokens?: number; json?: boolean },
  fetchImpl: FetchLike = fetch
): Promise<ChatOutcome> {
  try {
    const res = await fetchImpl(GEMINI_OPENAI_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: RESUME_EXTRACT_MODEL,
        messages: opts.messages,
        temperature: opts.temperature ?? 0.1,
        max_completion_tokens: opts.maxTokens ?? GEMINI_MAX_OUTPUT_TOKENS,
        ...(opts.json ? { response_format: { type: 'json_object' } } : {})
      })
    })
    if (!res.ok) return { ok: false, status: res.status, body: (await res.text().catch(() => '')).slice(0, 300) }
    const data = (await res.json()) as any
    const content = String(data?.choices?.[0]?.message?.content || '').trim()
    const finishReason = String(data?.choices?.[0]?.finish_reason || 'unknown')
    if (!content) return { ok: false, status: 502, body: `empty content (finish_reason=${finishReason})` }
    return { ok: true, content, finishReason }
  } catch (err: any) {
    return { ok: false, status: 0, body: String(err?.message || err) }
  }
}

async function groqChat(
  keys: string[],
  messages: ChatMessage[],
  fetchImpl: FetchLike
): Promise<ChatOutcome> {
  let last: ChatOutcome = { ok: false, status: 503, body: 'no Groq keys configured' }
  for (const key of keys) {
    try {
      const res = await fetchImpl(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: GROQ_FALLBACK_MODEL,
          messages,
          temperature: 0.1,
          max_completion_tokens: GROQ_FALLBACK_MAX_TOKENS,
          reasoning_effort: 'low'
        })
      })
      if (!res.ok) {
        last = { ok: false, status: res.status, body: (await res.text().catch(() => '')).slice(0, 300) }
        continue
      }
      const data = (await res.json()) as any
      const content = String(data?.choices?.[0]?.message?.content || '')
        .replace(/<think>[\s\S]*?<\/think>\n?/gi, '')
        .trim()
      const finishReason = String(data?.choices?.[0]?.finish_reason || 'unknown')
      if (content) return { ok: true, content, finishReason }
      last = { ok: false, status: 502, body: `empty content (finish_reason=${finishReason})` }
    } catch (err: any) {
      last = { ok: false, status: 0, body: String(err?.message || err) }
    }
  }
  return last
}

export const RESUME_REFINE_SYSTEM_PROMPT = `You are a professional resume parser and information extractor.
TASK: Extract ALL information from the raw resume text and structure it clearly.
GUIDELINES:
- EXTRACT ONLY: Use ONLY information explicitly present in the provided text. Do NOT invent anything.
- FORBIDDEN: Do NOT add, assume, or fabricate any details — no placeholder names, dates, companies, or universities.
- COMPLETENESS IS CRITICAL: The resume may be many pages long. Process it to the very end. Keep EVERY role, project, bullet, responsibility, number, metric, date, tool, link, certification and award. Never summarise, merge, shorten or drop a bullet to save space.
- Copy free-text paragraphs (summary, objective, "about me", "additional information", career interests) IN FULL, sentence by sentence. They are part of the resume, never commentary to skip.
- The headline / target-role line at the very top of the resume (e.g. "SOFTWARE ENGINEER | ML INFRASTRUCTURE") must be kept.
- If a field is missing from the resume, omit that section entirely.
- Output clean Markdown with these section headings, in this order (only include sections that exist). Each line below is: the exact heading to write, then what goes UNDER it:
  "## Personal Info" → full name, headline / target role line, email, phone, location, LinkedIn, GitHub, portfolio
  "## Professional Summary" → the exact summary or objective
  "## Tech Stack & Skills" → every technology, language, framework, tool, database
  "## Work Experience" → one "### Company — Job Title (Dates)" heading per role (if no company is named, use "### Job Title (Dates)" — never repeat the title in place of a company), then "- " bullets with all responsibilities and achievements, exact numbers kept
  "## Projects" → one "### Project Name" heading per project, then "- " bullets with description, tech used, outcomes/metrics
  "## Education" → institution, degree, field, dates, percentage/GPA
  "## Certifications & Courses"
  "## Achievements & Awards"
  "## Other" → anything else that fits none of the above (additional information / about-me paragraphs copied word for word, work authorization, languages, volunteering, publications, interests)
- Write each heading alone on its own line, exactly as quoted (no "→", no description, no content on the heading line). Its content starts on the next line.
- Output: ONLY the structured Markdown content. No greetings, no commentary, no extra text.`

export interface ResumeRefineResult {
  text: string
  /** True when the model hit its output ceiling, i.e. the end may be missing. */
  truncated: boolean
  provider: 'gemini' | 'groq'
}

/**
 * Full résumé → structured Markdown. Gemini first; Groq gpt-oss only when Gemini is
 * not configured or fails, so an outage degrades rather than breaks résumé upload.
 */
export async function refineResume(
  resumeText: string,
  deps: { geminiKey?: string; groqKeys: string[]; fetchImpl?: FetchLike }
): Promise<ResumeRefineResult | { error: string; status: number }> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const messages: ChatMessage[] = [
    { role: 'system', content: RESUME_REFINE_SYSTEM_PROMPT },
    { role: 'user', content: `Extract and structure ALL information from this resume:\n\n${resumeText}` }
  ]

  if (deps.geminiKey) {
    const g = await geminiChat(deps.geminiKey, { messages }, fetchImpl)
    if (g.ok) return { text: g.content, truncated: g.finishReason === 'length', provider: 'gemini' }
    console.warn(`[ResumeRefine] Gemini failed (${g.status}): ${g.body} — falling back to Groq`)
  }

  const q = await groqChat(deps.groqKeys, messages, fetchImpl)
  if (q.ok) return { text: q.content, truncated: q.finishReason === 'length', provider: 'groq' }
  return { error: `Resume extraction failed: ${q.body}`, status: 503 }
}

/** Gemini's JSON mode sometimes wraps a single object in an array. */
export function unwrapSingleObject(parsed: unknown): unknown {
  if (Array.isArray(parsed) && parsed.length === 1 && parsed[0] && typeof parsed[0] === 'object') {
    return parsed[0]
  }
  return parsed
}
