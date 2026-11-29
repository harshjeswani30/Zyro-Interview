import { describe, it, expect } from 'vitest'
import { buildRetrievalQuery } from './retrievalQuery'

describe('buildRetrievalQuery', () => {
  it('adds English glosses for a Devanagari work-experience question', () => {
    const q = buildRetrievalQuery('आप अपने पिछले कंपनियों में काम करने के अनुभव के बारे में बताइए')
    for (const word of ['experience', 'company', 'work', 'previous']) {
      expect(q).toContain(word)
    }
    // original text is kept first so Devanagari-indexed notes still match
    expect(q.startsWith('आप अपने')).toBe(true)
  })

  it('adds English glosses for a Roman Hinglish question', () => {
    const q = buildRetrievalQuery('aap apne pichle companies me kaam krne ke anubhav ke bare me bataiye')
    expect(q).toContain('experience')
    expect(q).toContain('previous')
  })

  it('leaves a plain English question unchanged', () => {
    const q = 'Tell me about your experience working in your previous companies'
    expect(buildRetrievalQuery(q)).toBe(q)
  })
})
