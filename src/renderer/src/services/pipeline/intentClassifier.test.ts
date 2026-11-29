import { describe, it, expect } from 'vitest'
import { classifyIntent } from './intentClassifier'

describe('classifyIntent', () => {
  it('correctly classifies practical and situational questions as behavioral', () => {
    // The user's exact query
    const res1 = classifyIntent('tum as a generalist image annotation kese kroge')
    expect(res1.intent).toBe('behavioral')
    expect(res1.isHindi).toBe(true)

    // Variations
    const res2 = classifyIntent('tum image annotation kaise karoge')
    expect(res2.intent).toBe('behavioral')
    expect(res2.isHindi).toBe(true)

    const res3 = classifyIntent('as a generalist image annotator, how would you approach this task?')
    expect(res3.intent).toBe('behavioral')
    expect(res3.isHindi).toBe(false)

    const res4 = classifyIntent('how would you handle edge cases in bounding box labeling?')
    expect(res4.intent).toBe('behavioral')
    expect(res4.isHindi).toBe(false)

    const res5 = classifyIntent('mushkil situation kaise handle karoge')
    expect(res5.intent).toBe('behavioral')
    expect(res5.isHindi).toBe(true)
  })

  it('preserves technical concept classification for theoretical queries', () => {
    const res1 = classifyIntent('How does TCP 3-way handshake work')
    expect(res1.intent).toBe('technical_concept')

    const res2 = classifyIntent('difference between process and thread')
    expect(res2.intent).toBe('technical_concept')
  })

  it('preserves dsa coding classification', () => {
    const res1 = classifyIntent('reverse a binary tree')
    expect(res1.intent).toBe('dsa_coding')
    expect(res1.isCoding).toBe(true)

    const res2 = classifyIntent('two sum problem leetcode')
    expect(res2.intent).toBe('dsa_coding')
    expect(res2.isCoding).toBe(true)
  })

  it('preserves system design classification', () => {
    const res = classifyIntent('design a distributed cache like redis')
    expect(res.intent).toBe('system_design')
  })

  // Regression: these fell through to general_factual, whose prompt carries no
  // resume, so Hindi versions got a generic answer.
  it('routes previous-company / work-experience questions to work_experience in every script', () => {
    const cases: [string, boolean][] = [
      ['आप अपने पिछले कंपनियों में काम करने के अनुभव के बारे में बताइए', true],
      ['aap apne pichle companies me kaam krne ke anubhav ke bare me bataiye', true],
      ['apne previous company experience ke baare mein batao', true],
      ['अपनी पिछली नौकरी के बारे में बताइए', true],
      ['aapne pichli company me kya kaam kiya', true],
      ['आपका experience कैसा रहा', true],
      ['aap kahan kaam karte ho abhi', true],
      ['aapka experience kya hai', true],
      ['Tell me about your experience working in your previous companies', false],
      ['Can you tell me about your work experience', false],
      ['What were your responsibilities in your last job?', false],
      ['Where have you worked before?', false]
    ]
    for (const [q, hindi] of cases) {
      const res = classifyIntent(q)
      expect(res.intent, q).toBe('work_experience')
      expect(res.isHindi, q).toBe(hindi)
    }
  })

  // Regression: bare words like "code", "sort", "scale", "what are" sent these to
  // coding / system design / definition, with no resume and a textbook voice.
  it('routes personal and HR questions by meaning, not by a stray keyword', () => {
    const cases: [string, string][] = [
      ['What are your strengths?', 'hr_personal'],
      ['What is your greatest weakness?', 'hr_personal'],
      ['What is your expected salary?', 'hr_personal'],
      ['Why do you want to join our company?', 'hr_personal'],
      ['Are you comfortable working night shifts?', 'hr_personal'],
      ['Where do you see yourself in five years?', 'hr_personal'],
      ['Do you have any questions for us?', 'hr_personal'],
      ['aapki strengths kya hai?', 'hr_personal'],
      ['aapki sabse badi kamzori kya hai?', 'hr_personal'],
      ['aap hamari company kyon join karna chahte ho?', 'hr_personal'],
      ['What is your code review process?', 'behavioral'],
      ['How do you sort out disagreements between annotators?', 'behavioral'],
      ['How do you ensure quality in your annotation work?', 'behavioral'],
      ['How do you scale your work when deadlines are tight?', 'behavioral'],
      ['Tell me about your distributed training project', 'project_deepdive'],
      ['What are the strengths of React?', 'definitional'],
      ['What is high availability?', 'definitional'],
      ['write a function to check palindrome', 'dsa_coding'],
      ['find the second highest salary in SQL', 'dsa_coding'],
      ['implement an LRU cache', 'dsa_coding'],
      ['How do you reverse a linked list?', 'dsa_coding'],
      ['How would you design a URL shortener?', 'system_design']
    ]
    for (const [q, expected] of cases) expect(classifyIntent(q).intent, q).toBe(expected)
  })

  it('does not steal technical "how does it work" questions', () => {
    expect(classifyIntent('react hooks kaise kaam karte hain').intent).not.toBe('work_experience')
    expect(classifyIntent('ये कैसे काम करते हैं').intent).not.toBe('work_experience')
    expect(classifyIntent('regression testing kya hai').intent).toBe('definitional')
    expect(classifyIntent('tell me about yourself').intent).toBe('identity')
    expect(classifyIntent('apne project ke baare mein batao').intent).toBe('project_deepdive')
  })
})

