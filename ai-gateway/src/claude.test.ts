/**
 * Claude Haiku 5.5 as the primary provider for /gateway/llm and /gateway/vision.
 *
 * What a live interview needs from this, each asserted below:
 *  - the desktop app keeps working unchanged: Claude's stream is re-shaped into the
 *    OpenAI `choices[0].delta.content` + `[DONE]` frames it already parses;
 *  - screenshots reach Claude as image blocks (data URLs converted, newest 3 kept);
 *  - Groq is a BACKUP only: a refusal, a 400, or a Claude outage (429/529/5xx/network
 *    after one quick retry) runs the old Groq key loop; a successful retry never does;
 *  - only LLM_PROVIDER=groq or a missing key switch Claude off (a user's own Groq key
 *    no longer does).
 *
 * Anthropic and Groq are both stubbed; no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app from './index'
import { buildClaudeBody, toClaudeMessages, toOpenAIFinish } from './claude'

const CLAUDE_URL = 'https://api.anthropic.com/v1/messages'
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'

interface Sent {
  url: string
  headers: Record<string, string>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any
}
let sent: Sent[] = []
let realFetch: typeof globalThis.fetch

function sse(frames: object[]): Response {
  const enc = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(`event: x\ndata: ${JSON.stringify(f)}\n\n`))
        c.close()
      }
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  )
}

const claudeTextStream = (...words: string[]): Response =>
  sse([
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...words.map((w) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' }
  ])

const claudeRefusalStream = (): Response =>
  sse([
    { type: 'message_start', message: {} },
    { type: 'message_delta', delta: { stop_reason: 'refusal' } },
    { type: 'message_stop' }
  ])

const groqJson = (content = 'groq answer'): Response =>
  new Response(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })

function stub(reply: (call: Sent, i: number) => Response): void {
  globalThis.fetch = vi.fn(async (input: unknown, init: Record<string, unknown>) => {
    const call: Sent = {
      url: String(input),
      headers: (init?.headers as Record<string, string>) || {},
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    }
    sent.push(call)
    return reply(call, sent.length - 1)
  }) as unknown as typeof globalThis.fetch
}

async function post(path: string, body: unknown, env: Record<string, string>): Promise<Response> {
  return app.request(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env
  )
}

const ENV = (tag: string, extra: Record<string, string> = {}): Record<string, string> => ({
  ANTHROPIC_API_KEY: 'sk-ant-test',
  GROQ_KEY_1: `gsk_${tag}_1`,
  ...extra
})

const ASK = {
  messages: [
    { role: 'system', content: 'You are the candidate.' },
    { role: 'user', content: 'Tell me about yourself.' }
  ]
}

beforeEach(() => {
  sent = []
  realFetch = globalThis.fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

describe('toClaudeMessages', () => {
  it('moves system turns to the top-level system prompt', () => {
    const r = toClaudeMessages(ASK.messages)
    expect(r.system).toBe('You are the candidate.')
    expect(r.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Tell me about yourself.' }] }])
  })

  it('converts a data-URL screenshot into a base64 image block', () => {
    const r = toClaudeMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is on screen?' },
          { type: 'image_url', image_url: { url: 'data:image/jpg;base64,AAAA' } }
        ]
      }
    ])
    expect(r.messages[0].content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' }
    })
  })

  it('drops empty text and leading/trailing assistant turns (no prefill on Haiku 5.5)', () => {
    const r = toClaudeMessages([
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: '  ' },
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'assistant', content: 'partial' }
    ])
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(r.messages[2].content[0]).toEqual({ type: 'text', text: 'Q2' })
  })
})

describe('buildClaudeBody', () => {
  it('turns thinking off at low effort for the fastest first word', () => {
    const body = buildClaudeBody({ model: 'claude-haiku-5-5', system: 's', messages: [], maxTokens: 100, stream: true })
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.output_config).toEqual({ effort: 'low' })
    expect(body).not.toHaveProperty('temperature')
  })

  it('maps stop reasons to OpenAI finish reasons', () => {
    expect(toOpenAIFinish('end_turn')).toBe('stop')
    expect(toOpenAIFinish('max_tokens')).toBe('length')
    expect(toOpenAIFinish('refusal')).toBe('content_filter')
  })
})

describe('/gateway/llm with Claude', () => {
  it('streams Claude text as OpenAI delta frames ending in [DONE]', async () => {
    stub((call) => (call.url === CLAUDE_URL ? claudeTextStream('I am ', 'a dev.') : groqJson()))
    const res = await post('/gateway/llm', { ...ASK, stream: true }, ENV('s1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('x-llm-provider')).toBe('claude')
    const text = await res.text()
    const deltas = text
      .split('\n\n')
      .filter((f) => f.startsWith('data: {'))
      .map((f) => JSON.parse(f.slice(6)).choices[0].delta.content ?? '')
    expect(deltas.join('')).toBe('I am a dev.')
    expect(text.trim().endsWith('data: [DONE]')).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].body.model).toBe('claude-haiku-5-5')
    expect(sent[0].headers['x-api-key']).toBe('sk-ant-test')
  })

  it('returns OpenAI-shaped JSON when not streaming', async () => {
    stub(() =>
      new Response(
        JSON.stringify({ model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Hi there' }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 2 } }),
        { status: 200 }
      )
    )
    const res = await post('/gateway/llm', ASK, ENV('j1'))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = (await res.json()) as any
    expect(data.choices[0].message.content).toBe('Hi there')
    expect(res.headers.get('x-finish-reason')).toBe('stop')
  })

  it('backs up to Groq when Claude refuses before the first word (no Claude retry)', async () => {
    stub((call) => (call.url === CLAUDE_URL ? claudeRefusalStream() : groqJson()))
    const res = await post('/gateway/llm', { ...ASK, stream: true }, ENV('r1'))
    expect(res.status).toBe(200)
    expect(sent.map((s) => s.url)).toEqual([CLAUDE_URL, GROQ_URL])
  })

  it.each([429, 500, 529])('on %i: one quick Claude retry, then the Groq key loop', async (status) => {
    stub((call) => (call.url === CLAUDE_URL ? new Response('busy', { status }) : groqJson('from groq')))
    const res = await post('/gateway/llm', ASK, ENV(`e${status}`))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((await res.json()) as any).choices[0].message.content).toBe('from groq')
    expect(sent.map((s) => s.url)).toEqual([CLAUDE_URL, CLAUDE_URL, GROQ_URL])
  })

  it('answers from Claude when the quick retry succeeds (Groq never called)', async () => {
    stub((call, i) =>
      i === 0
        ? new Response('overloaded', { status: 529 })
        : new Response(
            JSON.stringify({ content: [{ type: 'text', text: 'second try' }], stop_reason: 'end_turn', usage: {} }),
            { status: 200 }
          )
    )
    const res = await post('/gateway/llm', ASK, ENV('retry-ok'))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((await res.json()) as any).choices[0].message.content).toBe('second try')
    expect(sent.map((s) => s.url)).toEqual([CLAUDE_URL, CLAUDE_URL])
  })

  it('backs up to Groq on a network outage (Claude server down)', async () => {
    stub((call) => {
      if (call.url === CLAUDE_URL) throw new Error('ECONNRESET')
      return groqJson('from groq')
    })
    const res = await post('/gateway/llm', ASK, ENV('net'))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((await res.json()) as any).choices[0].message.content).toBe('from groq')
  })

  it('rotates through the Groq keys in the backup, like before the switch', async () => {
    stub((call) => {
      if (call.url === CLAUDE_URL) return new Response('down', { status: 503 })
      return call.headers.Authorization === 'Bearer gsk_rot_1' ? new Response('slow down', { status: 429 }) : groqJson('key 2')
    })
    const res = await post('/gateway/llm', ASK, ENV('rot', { GROQ_KEY_2: 'gsk_rot_2' }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((await res.json()) as any).choices[0].message.content).toBe('key 2')
    expect(sent.filter((s) => s.url === GROQ_URL).length).toBeGreaterThanOrEqual(2)
  })

  it('does not retry a 400 — straight to the Groq backup', async () => {
    stub((call) => (call.url === CLAUDE_URL ? new Response('bad request', { status: 400 }) : groqJson()))
    await post('/gateway/llm', ASK, ENV('bad'))
    expect(sent.map((s) => s.url)).toEqual([CLAUDE_URL, GROQ_URL])
  })

  it('uses Claude even when the user sends their own Groq key', async () => {
    stub(() => claudeTextStream('hi'))
    await app.request(
      '/gateway/llm',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-api-key': 'gsk_user_own' },
        body: JSON.stringify({ ...ASK, stream: true })
      },
      ENV('own')
    )
    expect(sent.map((s) => s.url)).toEqual([CLAUDE_URL])
  })

  it('stays on Groq only when LLM_PROVIDER=groq or no Anthropic key is set', async () => {
    stub(() => groqJson())
    await post('/gateway/llm', ASK, ENV('off', { LLM_PROVIDER: 'groq' }))
    await post('/gateway/llm', ASK, { GROQ_KEY_1: 'gsk_nokey_1' })
    expect(sent.every((s) => s.url === GROQ_URL)).toBe(true)
  })
})

describe('/gateway/vision with Claude', () => {
  it('sends the screenshot to Claude as an image block (newest 3 kept)', async () => {
    stub(() => claudeTextStream('Option B.'))
    const img = (n: number): object => ({ type: 'image_url', image_url: { url: `data:image/png;base64,IMG${n}` } })
    const res = await post(
      '/gateway/vision',
      { stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'Solve' }, img(1), img(2), img(3), img(4)] }] },
      ENV('v1')
    )
    expect(res.headers.get('x-llm-provider')).toBe('claude')
    const blocks = sent[0].body.messages[0].content
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(blocks.filter((b: any) => b.type === 'image').map((b: any) => b.source.data)).toEqual(['IMG2', 'IMG3', 'IMG4'])
  })

  it('backs up to Groq Qwen when Claude is overloaded', async () => {
    stub((call) => (call.url === CLAUDE_URL ? new Response('overloaded', { status: 529 }) : groqJson('qwen says B')))
    const res = await post(
      '/gateway/vision',
      { messages: [{ role: 'user', content: [{ type: 'text', text: 'Solve' }] }] },
      ENV('v2')
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((await res.json()) as any).choices[0].message.content).toBe('qwen says B')
    const groqCall = sent.find((s) => s.url === GROQ_URL)
    expect(groqCall?.body.model).toMatch(/^qwen\//)
  })
})
