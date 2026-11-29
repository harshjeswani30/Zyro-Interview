import { describe, it, expect, beforeAll } from 'vitest'
import { initAI, getSystemPrompt } from './aiService'
import { classifyIntent } from './pipeline/intentClassifier'
import { planAnswer } from './pipeline/answerPlanner'
import { detectUtteranceLanguage, type LanguageCode } from './pipeline/languagePolicy'

// The keyword classifier only knows English + Hinglish. These questions in the
// other supported languages all fall through to general_factual, which used to
// ship a resume-free, definition-shaped prompt. Every one must now get the resume
// and the adaptive (model-routed) answer shape.
const RESUME_MARKER = 'QA Engineer at Infosys 2022-2024 MARKER'

const QUESTIONS: [LanguageCode, string][] = [
  ['es', 'Háblame de tu experiencia en tus empresas anteriores'],
  ['es', '¿Cómo manejarías un conflicto con tu equipo?'],
  ['fr', 'Parlez-moi de votre expérience dans vos entreprises précédentes'],
  ['fr', 'Présentez-vous'],
  ['de', 'Erzählen Sie mir von Ihrer Berufserfahrung'],
  ['it', 'Parlami della tua esperienza lavorativa'],
  ['pt', 'Fale sobre sua experiência nas empresas anteriores'],
  ['nl', 'Vertel me over je werkervaring'],
  ['ru', 'Расскажите о своем опыте работы в предыдущих компаниях'],
  ['ja', '前の会社での経験について教えてください'],
  ['ja', '配列を反転する関数を書いてください']
]

beforeAll(() => {
  ;(globalThis as unknown as { window: unknown }).window = { api: {} }
  initAI({
    name: 'Test Candidate',
    role: 'QA Engineer',
    company: 'Acme',
    language: 'auto',
    resumeText: RESUME_MARKER,
    autoAnswer: true,
    experienceLevel: 'experienced',
    experienceDuration: '2 years',
    responseLanguages: ['en', 'es']
  })
})

describe('every language gets a resume-grounded, adaptive prompt', () => {
  for (const [lang, q] of QUESTIONS) {
    it(`${lang}: ${q}`, () => {
      const intent = classifyIntent(q)
      const plan = planAnswer(intent)
      const prompt = getSystemPrompt(intent, plan, '', '', lang)
      expect(prompt).toContain(RESUME_MARKER)
      // either a specific intent matched, or the adaptive router is present
      if (intent.intent === 'general_factual') {
        expect(prompt).toContain('may be in ANY language')
        expect(prompt).toContain('INTRODUCTION TEMPLATE')
      }
      // Cyrillic / kana detection is script-based; Latin ones rely on STT, skip.
      if (lang === 'ru' || lang === 'ja') expect(detectUtteranceLanguage({ text: q })).toBe(lang)
    })
  }

  it('technical questions also get the resume, so the candidate can tie them to their own work', () => {
    const intent = classifyIntent('What is polymorphism')
    expect(intent.intent).toBe('definitional')
    expect(getSystemPrompt(intent, planAnswer(intent), '', '', 'en')).toContain(RESUME_MARKER)
  })

  it('a pure coding problem still skips the resume', () => {
    const intent = classifyIntent('reverse a linked list')
    expect(intent.intent).toBe('dsa_coding')
    expect(getSystemPrompt(intent, planAnswer(intent), '', '', 'en')).not.toContain(RESUME_MARKER)
  })
})

describe('every answer is first person and on-topic', () => {
  const QS = [
    'What is polymorphism',
    'How does TCP work',
    'What are your strengths?',
    'How do you ensure quality in your work?',
    'design a rate limiter',
    'reverse a linked list',
    'tell me about yourself',
    'why?'
  ]

  it.each(QS)('%s → first-person voice, no third-person/neutral mode', (q) => {
    const intent = classifyIntent(q)
    const prompt = getSystemPrompt(intent, planAnswer(intent), '', '', 'en')
    expect(prompt).toContain('always in the first person')
    expect(prompt).not.toContain('without unnecessary personal narrative')
  })

  it.each(QS)('%s → no hard-coded annotation workflow, invented metrics or fake background', (q) => {
    const intent = classifyIntent(q)
    const prompt = getSystemPrompt(intent, planAnswer(intent), '', '', 'en')
    for (const banned of [
      'CVAT',
      'Label Studio',
      'class overlap',
      'calibration samples',
      'reduced rework by 15%',
      'modern scalable architectures'
    ]) {
      expect(prompt).not.toContain(banned)
    }
  })

  // Setup's "Applying for Role" is the job being interviewed FOR. The intro template
  // used to open "I am <name>, a <role>", claiming the candidate already had the job.
  it.each(['tell me about yourself', 'What are your strengths?', 'reverse a linked list'])(
    '%s → the applied-for role is never stated as the current job',
    (q) => {
      const intent = classifyIntent(q)
      const prompt = getSystemPrompt(intent, planAnswer(intent), '', '', 'en')
      expect(prompt).toContain('"QA Engineer" at Acme is the position I am APPLYING for')
      expect(prompt).not.toContain('Test Candidate, a QA Engineer')
    }
  )

  it('the introduction template says the role is being applied for', () => {
    const intent = classifyIntent('tell me about yourself')
    const prompt = getSystemPrompt(intent, planAnswer(intent), '', '', 'en')
    expect(prompt).toContain('I am now applying for the QA Engineer role at Acme')
  })

  it('HR questions get the short, plain HR shape with the resume', () => {
    const intent = classifyIntent('What are your strengths?')
    expect(intent.intent).toBe('hr_personal')
    const plan = planAnswer(intent)
    expect(plan.bulletsMax).toBeLessThanOrEqual(4)
    const prompt = getSystemPrompt(intent, plan, '', '', 'en')
    expect(prompt).toContain('HR / personal question')
    expect(prompt).toContain(RESUME_MARKER)
  })
})
