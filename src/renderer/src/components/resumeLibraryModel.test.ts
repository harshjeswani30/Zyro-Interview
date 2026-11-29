import { describe, expect, it } from 'vitest'
import { buildPreview, formatAdded, formatChars, shortResumeId } from './resumeLibraryModel'

describe('resumeLibraryModel', () => {
  it('shows the last 4 characters as the short id and formats char counts', () => {
    expect(shortResumeId('1732783554935')).toBe('4935')
    expect(formatChars(7940)).toBe('7,940 chars')
  })

  it('formats the added date from a Date.now() id', () => {
    const now = new Date(2026, 10, 28, 15, 0)
    expect(formatAdded(String(new Date(2026, 10, 28, 9, 0).getTime()), now)).toBe('Added today')
    expect(formatAdded(String(new Date(2026, 10, 27, 23, 0).getTime()), now)).toBe(
      'Added yesterday'
    )
    expect(formatAdded(String(new Date(2026, 10, 12).getTime()), now)).toBe('Added Nov 12')
    expect(formatAdded(String(new Date(2025, 0, 3).getTime()), now)).toBe('Added Jan 3, 2025')
    expect(formatAdded('not-a-timestamp', now)).toBe('')
  })

  it('marks headings and numbers matches across the whole text', () => {
    const { lines, matches } = buildPreview('## Skills\nReact, react native\nNode', 'REACT')
    expect(matches).toBe(2)
    expect(lines[0]).toEqual({
      kind: 'heading',
      segments: [{ text: 'Skills', match: -1, bold: false }]
    })
    expect(lines[1].kind).toBe('text')
    expect(lines[1].segments).toEqual([
      { text: 'React', match: 0, bold: false },
      { text: ', ', match: -1, bold: false },
      { text: 'react', match: 1, bold: false },
      { text: ' native', match: -1, bold: false }
    ])
    expect(lines[2].segments).toEqual([{ text: 'Node', match: -1, bold: false }])
  })

  it('turns **bold** into bold runs and strips bullet markers', () => {
    const { lines } = buildPreview('- **Software Engineer** at Acme\n## **Projects**', '')
    expect(lines[0]).toEqual({
      kind: 'bullet',
      segments: [
        { text: 'Software Engineer', match: -1, bold: true },
        { text: ' at Acme', match: -1, bold: false }
      ]
    })
    expect(lines[1]).toEqual({
      kind: 'heading',
      segments: [{ text: 'Projects', match: -1, bold: false }]
    })
  })

  it('finds matches inside bold text', () => {
    const { lines, matches } = buildPreview('**Senior React dev**', 'react')
    expect(matches).toBe(1)
    expect(lines[0].segments).toEqual([
      { text: 'Senior ', match: -1, bold: true },
      { text: 'React', match: 0, bold: true },
      { text: ' dev', match: -1, bold: true }
    ])
  })

  it('returns plain lines when the query is blank', () => {
    const { lines, matches } = buildPreview('a\n\nb', '  ')
    expect(matches).toBe(0)
    expect(lines.map((l) => l.kind)).toEqual(['text', 'blank', 'text'])
  })
})
