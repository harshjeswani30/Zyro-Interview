import type { LanguageCode } from '../services/pipeline/languagePolicy'

/** Steps, field rules and navigation rules for the Profile Setup wizard (ProfileWizard.tsx). */

export type ProfileStep = 0 | 1 | 2 | 3
export const LAST_PROFILE_STEP: ProfileStep = 3

export const PROFILE_STEPS: ReadonlyArray<{ title: string; question: string; help: string }> = [
  {
    title: 'Who you are',
    question: 'Who are you?',
    help: 'Zyro answers in first person, as you. Use the name you would give the interviewer.'
  },
  {
    title: 'Target job',
    question: 'What job are you interviewing for?',
    help: "The role you're applying for, not the job you have now."
  },
  {
    title: 'Answers',
    question: 'How should Zyro answer?',
    help: 'Choose when Zyro replies and which languages it replies in.'
  },
  {
    title: 'Experience',
    question: 'Your experience',
    help: 'This sets how senior your answers sound.'
  }
]

export interface ProfileValues {
  name: string
  role: string
  company: string
  autoAnswer: boolean
  responseLanguages: LanguageCode[]
  codingLanguage: string
  experienceLevel: 'fresher' | 'experienced'
  experienceDuration: string
  workHistory: string
}

export type ProfilePatch = Partial<ProfileValues>

export const MAX_RESPONSE_LANGUAGES = 2

/** Required fields per step. Company and past work details are optional. */
export function isProfileStepValid(step: ProfileStep, v: ProfileValues): boolean {
  switch (step) {
    case 0:
      return v.name.trim() !== ''
    case 1:
      return v.role.trim() !== ''
    case 2:
      return v.responseLanguages.length > 0 && v.codingLanguage.trim() !== ''
    case 3:
      return v.experienceLevel === 'fresher' || v.experienceDuration.trim() !== ''
  }
}

/** First step with a missing required field, or null when the whole profile is complete. */
export function firstInvalidProfileStep(v: ProfileValues): ProfileStep | null {
  for (const s of [0, 1, 2, 3] as ProfileStep[]) {
    if (!isProfileStepValid(s, v)) return s
  }
  return null
}

/** A step can be opened once every step before it is valid. */
export function canOpenProfileStep(target: ProfileStep, v: ProfileValues): boolean {
  for (let s = 0; s < target; s++) {
    if (!isProfileStepValid(s as ProfileStep, v)) return false
  }
  return true
}
