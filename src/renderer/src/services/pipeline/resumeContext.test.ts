import { describe, it, expect } from 'vitest'
import { buildResumeContext, RESUME_CONTEXT_BUDGET } from './resumeContext'

const bullets = (topic: string, n: number): string =>
  Array.from({ length: n }, (_, i) => `- ${topic} responsibility ${i}: built and tested features, improved release quality by ${i + 5}%.`).join('\n')

const COMPANIES = ['Infosys', 'TCS', 'Wipro', 'Accenture', 'Cognizant', 'Zoho']

// A long refined résumé in the layout /gateway/resume-refine produces (~20k chars).
const LONG = [
  '## Personal Info',
  '- Name: Test Candidate, email test@example.com',
  '## Professional Summary',
  'QA engineer with 8 years of experience in automation and API testing.',
  '## Tech Stack & Skills',
  '- Selenium, Java, Postman, SQL, Jenkins, Playwright',
  '## Work Experience',
  ...COMPANIES.map((c, i) => `### ${c} — QA Engineer (${2010 + i * 2}-${2012 + i * 2})\n${bullets(c, 22)}`),
  '## Projects',
  ...Array.from({ length: 6 }, (_, i) => `### Project ${i} PaymentFlow${i}\n${bullets(`project${i}`, 10)}`),
  '## Education',
  '- B.Tech Computer Science, RGPV Bhopal, 2010',
  '## Certifications & Courses',
  '- ISTQB Foundation'
].join('\n')

describe('buildResumeContext', () => {
  it('sends a résumé that fits the budget whole and unchanged', () => {
    const short = '## Skills\n- Java\n## Work Experience\n### Infosys — QA\n- testing'
    expect(buildResumeContext(short, 'anything')).toBe(short)
  })

  it('a long résumé stays within budget but its outline names EVERY role and project', () => {
    expect(LONG.length).toBeGreaterThan(RESUME_CONTEXT_BUDGET * 2)
    const ctx = buildResumeContext(LONG, 'tell me about your experience')
    expect(ctx.length).toBeLessThanOrEqual(RESUME_CONTEXT_BUDGET + 50)
    for (const c of COMPANIES) expect(ctx).toContain(`${c} — QA Engineer`)
    for (let i = 0; i < 6; i++) expect(ctx).toContain(`PaymentFlow${i}`)
    expect(ctx).toContain('Education')
    // core profile is always present
    expect(ctx).toContain('8 years of experience')
    expect(ctx).toContain('Selenium, Java')
  })

  it('pulls the details of the company the question is about, even the last one', () => {
    const ctx = buildResumeContext(LONG, 'What did you do at Zoho?')
    expect(ctx).toContain('Zoho responsibility 11')
  })

  it('works for a Hindi question about a specific project', () => {
    const ctx = buildResumeContext(LONG, 'PaymentFlow5 project ke baare mein bataiye')
    expect(ctx).toContain('project5 responsibility 5')
  })

  it('handles empty input', () => {
    expect(buildResumeContext('', 'q')).toBe('')
    expect(buildResumeContext(undefined)).toBe('')
  })
})
