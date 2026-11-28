import { describe, it, expect } from 'vitest'
import { refineResume, unwrapSingleObject, GEMINI_MAX_OUTPUT_TOKENS, RESUME_EXTRACT_MODEL } from './resumeExtract'

type Call = { url: string; body: any }

function fakeFetch(responses: Array<{ status: number; json?: any; text?: string }>) {
  const calls: Call[] = []
  const impl = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    const r = responses.shift() ?? { status: 500, text: 'no more responses' }
    return new Response(r.json ? JSON.stringify(r.json) : r.text ?? '', { status: r.status })
  }
  return { impl, calls }
}

const ok = (content: string, finish = 'stop') => ({
  status: 200,
  json: { choices: [{ message: { content }, finish_reason: finish }] }
})

// ~25,000 chars — a 4-5 page résumé, well past the old 8000-char cut.
const LONG_RESUME = Array.from({ length: 250 }, (_, i) => `Line ${i}: worked on project ${i} at company ${i % 7}.`).join('\n') + '\nLAST_LINE_MARKER'

describe('refineResume', () => {
  it('sends the WHOLE résumé to Gemini 3.5 Flash-Lite with the model output ceiling', async () => {
    const { impl, calls } = fakeFetch([ok('## Work Experience\n- done')])
    const res = await refineResume(LONG_RESUME, { geminiKey: 'g-key', groqKeys: ['gsk_x'], fetchImpl: impl })

    expect(res).toMatchObject({ provider: 'gemini', truncated: false })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('generativelanguage.googleapis.com')
    expect(calls[0].body.model).toBe(RESUME_EXTRACT_MODEL)
    expect(calls[0].body.max_completion_tokens).toBe(GEMINI_MAX_OUTPUT_TOKENS)
    expect(calls[0].body.messages[1].content).toContain('LAST_LINE_MARKER')
    // Gemini's OpenAI endpoint 400s on these, so they must never be sent.
    expect(calls[0].body).not.toHaveProperty('presence_penalty')
    expect(calls[0].body).not.toHaveProperty('frequency_penalty')
  })

  it('flags truncation when the model hits its output ceiling', async () => {
    const { impl } = fakeFetch([ok('## Work Experience', 'length')])
    const res = await refineResume('resume', { geminiKey: 'g', groqKeys: [], fetchImpl: impl })
    expect(res).toMatchObject({ truncated: true })
  })

  it('falls back to Groq gpt-oss when Gemini fails', async () => {
    const { impl, calls } = fakeFetch([{ status: 429, text: 'quota' }, ok('## Skills\n- Java')])
    const res = await refineResume(LONG_RESUME, { geminiKey: 'g', groqKeys: ['gsk_a'], fetchImpl: impl })
    expect(res).toMatchObject({ provider: 'groq', text: '## Skills\n- Java' })
    expect(calls[1].url).toContain('api.groq.com')
    expect(calls[1].body.messages[1].content).toContain('LAST_LINE_MARKER')
  })

  it('uses Groq directly when no Gemini key is configured', async () => {
    const { impl, calls } = fakeFetch([ok('text')])
    await refineResume('resume', { groqKeys: ['gsk_a'], fetchImpl: impl })
    expect(calls[0].url).toContain('api.groq.com')
  })

  it('returns an error when every provider fails', async () => {
    const { impl } = fakeFetch([{ status: 500 }, { status: 500 }])
    const res = await refineResume('resume', { geminiKey: 'g', groqKeys: ['gsk_a'], fetchImpl: impl })
    expect(res).toHaveProperty('error')
  })
})

describe('unwrapSingleObject', () => {
  it('unwraps a one-object array and leaves everything else alone', () => {
    expect(unwrapSingleObject([{ name: 'A' }])).toEqual({ name: 'A' })
    expect(unwrapSingleObject({ name: 'A' })).toEqual({ name: 'A' })
    expect(unwrapSingleObject([1, 2])).toEqual([1, 2])
  })
})
