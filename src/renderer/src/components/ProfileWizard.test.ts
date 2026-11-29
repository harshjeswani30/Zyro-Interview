import { describe, expect, it } from 'vitest'
import {
  canOpenProfileStep,
  firstInvalidProfileStep,
  isProfileStepValid,
  type ProfileValues
} from './profileWizardModel'

const complete: ProfileValues = {
  name: 'Harsh Jeswani',
  role: 'Generalist for Data Annotator',
  company: '',
  autoAnswer: true,
  responseLanguages: ['en'],
  codingLanguage: 'Python',
  experienceLevel: 'fresher',
  experienceDuration: '',
  workHistory: ''
}

describe('ProfileWizard validation', () => {
  it('treats a filled fresher profile as complete (company and work history are optional)', () => {
    expect(firstInvalidProfileStep(complete)).toBeNull()
  })

  it('requires a non-blank name on step 1 and role on step 2', () => {
    expect(isProfileStepValid(0, { ...complete, name: '   ' })).toBe(false)
    expect(isProfileStepValid(1, { ...complete, role: '' })).toBe(false)
  })

  it('requires at least one answer language and a coding language', () => {
    expect(isProfileStepValid(2, { ...complete, responseLanguages: [] })).toBe(false)
    expect(isProfileStepValid(2, { ...complete, codingLanguage: '' })).toBe(false)
    expect(isProfileStepValid(2, { ...complete, responseLanguages: ['en', 'hi'] })).toBe(true)
  })

  it('requires "How long?" only for experienced candidates', () => {
    const experienced = { ...complete, experienceLevel: 'experienced' as const }
    expect(isProfileStepValid(3, experienced)).toBe(false)
    expect(isProfileStepValid(3, { ...experienced, experienceDuration: '2.5 years' })).toBe(true)
    expect(firstInvalidProfileStep(experienced)).toBe(3)
  })

  it('only opens a step once every earlier step is valid', () => {
    const noRole = { ...complete, role: '' }
    expect(canOpenProfileStep(1, noRole)).toBe(true)
    expect(canOpenProfileStep(2, noRole)).toBe(false)
    expect(canOpenProfileStep(3, complete)).toBe(true)
    expect(firstInvalidProfileStep(noRole)).toBe(1)
  })
})
