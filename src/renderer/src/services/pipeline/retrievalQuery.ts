// retrievalQuery.ts — cross-lingual query expansion for the on-device RAG search.
//
// The local vector store is a lexical hash embedding plus a keyword-overlap boost,
// and the résumé / notes it indexes are almost always written in English. A Hindi
// question ("आप अपने पिछले कंपनियों में काम करने के अनुभव के बारे में बताइए") shares
// zero tokens with an English résumé, so retrieval returned noise while the same
// question in English ("experience", "companies") hit the Work Experience chunk.
//
// We fix that on the query side only: append the Roman transliteration (which
// turns Whisper's Devanagari tech words — कंपनी, प्रोजेक्ट, टेस्टिंग — back into
// English) and an English gloss of the Hindi career vocabulary. The transcript sent
// to the LLM is untouched; this string is used ONLY as the search query.

import { devanagariToRoman } from './devanagariToRoman'

// Keys are lowercase Roman forms: what devanagariToRoman emits for the Devanagari
// spelling, plus the common ways people type the same word in Hinglish.
const GLOSS: Record<string, string> = {
  anubhav: 'experience', anubhaw: 'experience', tajurba: 'experience', tajurbaa: 'experience',
  kaam: 'work', naukri: 'job', naukari: 'job',
  kampani: 'company', kampaniyon: 'company', kampniyon: 'company', kampniyo: 'company',
  companiyon: 'company', companiyo: 'company',
  pichhle: 'previous', pichhli: 'previous', pichle: 'previous', pichli: 'previous',
  puraani: 'previous', purani: 'previous', purane: 'previous', puraane: 'previous',
  padhaaee: 'education', padhai: 'education', padhaai: 'education', shiksha: 'education',
  kolej: 'college', digri: 'degree',
  kaushal: 'skills', hunar: 'skills',
  jimmedaari: 'responsibilities', zimmedaari: 'responsibilities', jimmedari: 'responsibilities',
  zimmedari: 'responsibilities', zimmedariyan: 'responsibilities', jimmedariyan: 'responsibilities',
  upalabdhi: 'achievement', uplabdhi: 'achievement',
  bhoomika: 'role', bhumika: 'role',
  prshikshan: 'training', prashikshan: 'training',
  takneek: 'technology', taknik: 'technology',
  pariyojna: 'project', pariyojana: 'project',
  intarnship: 'internship', ophis: 'office',
  sanstha: 'organization', sangathan: 'organization'
}

/**
 * Search-only query: the original text, its Roman form when it had Devanagari,
 * and English glosses for Hindi career words. Pure; safe to call on any string.
 */
export function buildRetrievalQuery(transcript: string): string {
  if (!transcript) return transcript
  const roman = devanagariToRoman(transcript)
  const tokens = roman.toLowerCase().split(/[^a-z]+/).filter(Boolean)

  const extras = new Set<string>()
  for (const t of tokens) {
    const gloss = GLOSS[t]
    if (gloss) extras.add(gloss)
  }

  const parts = [transcript]
  if (roman !== transcript) parts.push(roman)
  if (extras.size > 0) parts.push([...extras].join(' '))
  return parts.join(' ')
}
