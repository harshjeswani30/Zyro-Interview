/**
 * Claude (Anthropic Messages API) as the primary provider for live answers and
 * screen scans, behind the gateway's existing OpenAI-shaped wire format.
 *
 * The desktop app speaks OpenAI chat-completions to this gateway: it reads
 * `choices[0].delta.content` frames + `[DONE]` when streaming, and
 * `choices[0].message.content` otherwise (src/main/sseParser.ts). Everything here
 * translates to and from that shape, so switching provider needs no desktop build.
 *
 * Failure contract: `callClaude` returns a Response that is safe to hand to the
 * client, or `null` meaning "Claude did not produce an answer" — the route then runs
 * its Groq key loop as the backup (e.g. a Claude outage). Transient failures get one
 * quick retry on the same key first. Once the first word has been streamed the answer
 * is committed (a stream the client is reading can't restart).
 */

export const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages'
export const DEFAULT_CLAUDE_MODEL = 'claude-haiku-5-5'
const ANTHROPIC_VERSION = '2023-06-01'

export interface ClaudeEnv {
  ANTHROPIC_API_KEY?: string
  /** 'claude' (default when a key is set) or 'groq' to switch Claude off without a code change. */
  LLM_PROVIDER?: string
  /** Optional model override; defaults to claude-haiku-5-5. */
  CLAUDE_MODEL?: string
}

/** True when live answers / vision should go to Claude first. */
export function claudeEnabled(env: ClaudeEnv): boolean {
  if (!env.ANTHROPIC_API_KEY) return false
  return (env.LLM_PROVIDER || 'claude').toLowerCase() !== 'groq'
}

// ── Request shaping ─────────────────────────────────────────────────────────

type ClaudeTextBlock = { type: 'text'; text: string }
type ClaudeImageBlock = {
  type: 'image'
  source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string }
}
type ClaudeBlock = ClaudeTextBlock | ClaudeImageBlock
export interface ClaudeMessage {
  role: 'user' | 'assistant'
  content: ClaudeBlock[]
}

const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i
const CLAUDE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

/** One OpenAI content part → a Claude block (or null when it can't be represented). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toBlock(part: any): ClaudeBlock | null {
  if (typeof part === 'string') return part.trim() ? { type: 'text', text: part } : null
  if (part?.type === 'text') {
    const text = typeof part.text === 'string' ? part.text : ''
    return text.trim() ? { type: 'text', text } : null
  }
  if (part?.type === 'image_url') {
    const url: string = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url || ''
    const m = DATA_URL.exec(url)
    if (m) {
      const mediaType = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()
      if (!CLAUDE_IMAGE_TYPES.has(mediaType)) return null
      return { type: 'image', source: { type: 'base64', media_type: mediaType, data: m[2] } }
    }
    if (/^https?:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } }
  }
  return null
}

/**
 * OpenAI chat messages → Claude `system` + `messages`.
 *
 * - every `system` turn (anywhere) is joined into the top-level system prompt;
 * - empty text is dropped (Claude 400s on empty text blocks / empty messages);
 * - leading assistant turns are dropped (the first message must be the user's);
 * - trailing assistant turns are dropped (Haiku 5.5 rejects assistant prefill).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toClaudeMessages(messages: any[]): { system: string; messages: ClaudeMessage[] } {
  const systemParts: string[] = []
  const out: ClaudeMessage[] = []

  for (const msg of Array.isArray(messages) ? messages : []) {
    const role = msg?.role
    if (role === 'system') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
              msg.content.map((p: any) => (p?.type === 'text' ? p.text || '' : '')).join('\n')
            : ''
      if (text.trim()) systemParts.push(text.trim())
      continue
    }
    if (role !== 'user' && role !== 'assistant') continue
    const parts = Array.isArray(msg.content) ? msg.content : [msg.content ?? '']
    const blocks = parts.map(toBlock).filter((b: ClaudeBlock | null): b is ClaudeBlock => b !== null)
    if (blocks.length === 0) continue
    out.push({ role, content: blocks })
  }

  while (out.length && out[0].role !== 'user') out.shift()
  while (out.length && out[out.length - 1].role !== 'user') out.pop()

  return { system: systemParts.join('\n\n'), messages: out }
}

/** Fastest settings for a live answer: no thinking, low effort. */
export function buildClaudeBody(opts: {
  model: string
  system: string
  messages: ClaudeMessage[]
  maxTokens: number
  stream: boolean
}): Record<string, unknown> {
  return {
    model: opts.model,
    max_tokens: opts.maxTokens,
    ...(opts.system ? { system: opts.system } : {}),
    messages: opts.messages,
    stream: opts.stream,
    // Haiku 5.5 thinks by default; thinking tokens bill as output and delay the
    // first word. Disabled is accepted at effort `high` or below.
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' }
  }
}

// ── Response shaping (Claude → OpenAI wire format) ──────────────────────────

const FINISH: Record<string, string> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  refusal: 'content_filter',
  tool_use: 'tool_calls',
  pause_turn: 'stop'
}

export function toOpenAIFinish(stopReason: string | null | undefined): string {
  return FINISH[stopReason || ''] || 'stop'
}

export function openAIChunk(model: string, delta: Record<string, string>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    object: 'chat.completion.chunk',
    model,
    choices: [{ index: 0, delta, finish_reason: finish }]
  })}\n\n`
}

/** A buffered Claude message → the OpenAI chat-completion JSON the client reads. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toOpenAICompletion(msg: any): Record<string, unknown> {
  const text = (Array.isArray(msg?.content) ? msg.content : [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .filter((b: any) => b?.type === 'text')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((b: any) => b.text || '')
    .join('')
    .trim()
  return {
    object: 'chat.completion',
    model: msg?.model,
    choices: [
      { index: 0, message: { role: 'assistant', content: text }, finish_reason: toOpenAIFinish(msg?.stop_reason) }
    ],
    usage: {
      prompt_tokens: msg?.usage?.input_tokens ?? 0,
      completion_tokens: msg?.usage?.output_tokens ?? 0,
      total_tokens: (msg?.usage?.input_tokens ?? 0) + (msg?.usage?.output_tokens ?? 0)
    }
  }
}

interface SseEvent {
  type?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any
}

/** Reads Claude SSE frames off a byte stream, one parsed `data:` object at a time. */
async function* readClaudeEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let cut: number
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, cut)
        buf = buf.slice(cut + 2)
        const data = frame
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('')
        if (!data) continue
        try {
          yield JSON.parse(data) as SseEvent
        } catch {
          // ignore a malformed frame rather than killing the answer
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

const textOf = (e: SseEvent): string =>
  e.type === 'content_block_delta' && e.delta?.type === 'text_delta' ? String(e.delta.text || '') : ''

/**
 * Peeks the Claude stream until the first visible word. Returns `null` when the stream
 * ends (refusal, error event, empty answer) before any text — the caller then falls
 * back to Groq. Otherwise returns an OpenAI-format SSE stream that replays what was
 * peeked and forwards the rest.
 */
export async function claudeStreamToOpenAI(
  body: ReadableStream<Uint8Array>,
  model: string
): Promise<ReadableStream<Uint8Array> | null> {
  const events = readClaudeEvents(body)
  const bail = async (): Promise<null> => {
    await events.return(undefined) // releases the reader
    await body.cancel().catch(() => {}) // and frees the upstream connection
    return null
  }
  let first = ''
  for (;;) {
    const { value, done } = await events.next()
    if (done) return bail()
    if (value.type === 'error') return bail()
    if (value.type === 'message_delta' && value.delta?.stop_reason) return bail() // ended with no text
    first = textOf(value)
    if (first) break
  }

  const enc = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(enc.encode(openAIChunk(model, { role: 'assistant', content: first })))
      let finish = 'stop'
      try {
        for await (const e of events) {
          const t = textOf(e)
          if (t) controller.enqueue(enc.encode(openAIChunk(model, { content: t })))
          if (e.type === 'message_delta' && e.delta?.stop_reason) finish = toOpenAIFinish(e.delta.stop_reason)
          if (e.type === 'error') {
            console.warn('[Claude] stream error mid-answer:', JSON.stringify(e.error || e).slice(0, 200))
            break
          }
        }
      } catch (err) {
        console.warn('[Claude] stream read failed mid-answer:', (err as Error)?.message)
      }
      controller.enqueue(enc.encode(openAIChunk(model, {}, finish)))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
}

// ── The call ────────────────────────────────────────────────────────────────

export interface ClaudeCallResult {
  /** OpenAI-shaped response for the client, or null when Claude could not answer. */
  response: Response | null
  /** Short reason when `response` is null (for logs and the error body). */
  reason?: string
}

/** Statuses worth another try on the SAME key: overload, rate limit, server hiccup. */
const TRANSIENT = new Set([408, 429, 500, 502, 503, 504, 529])
const MAX_ATTEMPTS = 3
const BACKOFF_MS = [400, 1000]
const MAX_RETRY_AFTER_MS = 2000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * One Claude key. A transient failure (network, 408/429/5xx/529) is retried on the
 * same key; a refusal or a 4xx request error is not (it would fail the same way).
 *
 * `maxAttempts` / `maxWaitMs` let a caller that HAS a backup keep this short: the live
 * routes pass 2 attempts and ≤500 ms of waiting, so a Claude outage costs well under a
 * second before the Groq key loop takes over. Without a backup the defaults (3
 * attempts, up to 2 s per wait) favour a late answer over no answer.
 */
export async function callClaude(
  env: ClaudeEnv,
  opts: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[]
    maxTokens: number
    stream: boolean
    headers: Record<string, string>
    label: string
    maxAttempts?: number
    maxWaitMs?: number
  }
): Promise<ClaudeCallResult> {
  const attempts = Math.max(1, opts.maxAttempts ?? MAX_ATTEMPTS)
  const waitCap = opts.maxWaitMs ?? MAX_RETRY_AFTER_MS
  let last: ClaudeCallResult & { transient?: boolean; retryAfterMs?: number } = { response: null }
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const t0 = Date.now()
    last = await callClaudeOnce(env, opts)
    if (last.response) {
      console.log(`[Claude] ${opts.label} ok on attempt ${attempt} (${Date.now() - t0}ms to first byte)`)
      return last
    }
    console.warn(`[Claude] ${opts.label} attempt ${attempt} failed: ${last.reason}`)
    if (!last.transient || attempt === attempts) break
    await sleep(Math.min(last.retryAfterMs ?? BACKOFF_MS[attempt - 1] ?? 1000, waitCap))
  }
  return { response: null, reason: last.reason }
}

async function callClaudeOnce(
  env: ClaudeEnv,
  opts: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[]
    maxTokens: number
    stream: boolean
    headers: Record<string, string>
    label: string
  }
): Promise<ClaudeCallResult & { transient?: boolean; retryAfterMs?: number }> {
  const model = env.CLAUDE_MODEL || DEFAULT_CLAUDE_MODEL
  const { system, messages } = toClaudeMessages(opts.messages)
  if (messages.length === 0) return { response: null, reason: 'no user message to send' }

  let res: Response
  try {
    res = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY || '',
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json'
      },
      body: JSON.stringify(buildClaudeBody({ model, system, messages, maxTokens: opts.maxTokens, stream: opts.stream }))
    })
  } catch (err) {
    return { response: null, reason: `network: ${(err as Error)?.message}`, transient: true }
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    const retryAfter = parseFloat(res.headers.get('retry-after') || '')
    return {
      response: null,
      reason: `HTTP ${res.status}: ${detail.slice(0, 200)}`,
      transient: TRANSIENT.has(res.status),
      retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined
    }
  }

  if (opts.stream) {
    if (!res.body) return { response: null, reason: 'empty stream body' }
    const out = await claudeStreamToOpenAI(res.body, model)
    if (!out) return { response: null, reason: 'stream ended before any text (refusal or error)' }
    return {
      response: new Response(out, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          ...opts.headers,
          'x-gateway-stream': '1',
          'x-llm-provider': 'claude',
          'x-llm-model': model
        }
      })
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const msg = (await res.json().catch(() => null)) as any
  if (!msg) return { response: null, reason: 'unreadable JSON' }
  if (msg.stop_reason === 'refusal') return { response: null, reason: 'refusal' }
  const completion = toOpenAICompletion(msg)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content = (completion.choices as any[])[0].message.content as string
  if (!content) return { response: null, reason: 'empty answer' }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const finish = (completion.choices as any[])[0].finish_reason as string
  return {
    response: new Response(JSON.stringify(completion), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...opts.headers,
        'x-finish-reason': finish,
        'x-llm-provider': 'claude',
        'x-llm-model': model
      }
    })
  }
}
