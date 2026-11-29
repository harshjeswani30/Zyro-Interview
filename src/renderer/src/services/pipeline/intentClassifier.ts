// intentClassifier.ts - Natively-style Question & Intent Classification Engine

import { detectUtteranceLanguage } from './languagePolicy'

export type QuestionIntent =
  | 'definitional'
  | 'technical_concept'
  | 'dsa_coding'
  | 'system_design'
  | 'behavioral'
  | 'identity'
  | 'project_deepdive'
  | 'work_experience'
  | 'followup'
  | 'hr_personal'
  | 'general_factual'

export interface IntentResult {
  intent: QuestionIntent
  isCoding: boolean
  isHindi: boolean
  requiresExample: boolean
}

// Hinglish counterparts of the English intent cues below. Hindi questions put the
// interrogative at the END ("regression testing kya hai?") instead of the start,
// so these can't reuse the `^`-anchored English patterns. Both Roman Hinglish and
// Devanagari spellings are listed because Whisper emits either depending on how
// much of the sentence was actually spoken in Hindi.
const HINGLISH = {
  coding: /\b(code likho|code likhiye|code kar|program likho|program banao|function likho|function banao|implement karo|solve karo|likh kar dikhao)\b|\u0915\u094B\u0921 (\u0932\u093F\u0916\u094B|\u0932\u093F\u0916\u093F\u090F|\u0915\u0940\u091C\u093F\u090F)|\u092A\u094D\u0930\u094B\u0917\u094D\u0930\u093E\u092E (\u0932\u093F\u0916\u094B|\u092C\u0928\u093E\u0913)/i,
  systemDesign: /\b(design karo|design kaise|kaise scale|scale kaise|architecture kaisa|architecture batao)\b|\u0921\u093F\u091C\u093C\u093E\u0907\u0928 \u0915\u0948\u0938\u0947|\u0906\u0930\u094D\u0915\u093F\u091F\u0947\u0915\u094D\u091A\u0930/i,
  identity: /\b(apne baare mein batao|apne baare me batao|apne bare me batao|apna introduction|khud ke baare mein|apne aap ke baare mein|apni jaankari)\b|\u0905\u092A\u0928\u0947 \u092C\u093E\u0930\u0947 \u092E\u0947\u0902 (\u092C\u0924\u093E\u0907\u090F|\u092C\u0924\u093E\u0913|\u092C\u0924\u093E\u092F\u0947\u0902)|\u0905\u092A\u0928\u093E (\u092A\u0930\u093F\u091A\u092F|\u0907\u0902\u091F\u094D\u0930\u094B\u0921\u0915\u094D\u0936\u0928)/i,
  behavioral: /\b(kaise handle|kese handle|kaise karoge|kese karoge|kaise kroge|kese kroge|kaise approach|kese approach|kaise manage|kese manage|kaise solve|kese solve|tum\b[\s\S]*?\b(kaise|kese)\b|aap\b[\s\S]*?\b(kaise|kese)\b|as a\b[\s\S]*?\b(kaise|kese)\b|kabhi aisa hua|koi aisa time|mushkil situation|problem aayi to|conflict hua|galti hui)\b|\u0915\u0948\u0938\u0947 (\u0939\u0948\u0902\u0921\u0932|\u0938\u0902\u092D\u093E\u0932\u0924\u0947|\u0915\u0930\u094B\u0917\u0947)|\u092E\u0941\u0936\u094D\u0915\u093F\u0932 (\u0938\u094D\u0925\u093F\u0924\u093F|\u0938\u093F\u091A\u0941\u090F\u0936\u0928)/i,
  project: /\b(project ke baare mein|project ke bare me|project mein kya kiya|apne project|tech stack kya|kaunsi technology use)\b|\u092A\u094D\u0930\u094B\u091C\u0947\u0915\u094D\u091F (\u0915\u0947 \u092C\u093E\u0930\u0947 \u092E\u0947\u0902|\u092E\u0947\u0902 \u0915\u094D\u092F\u093E)/i,
  definitional: /\b(kya hai|kya hota hai|kya hoti hai|kya hote hain|kya matlab|matlab kya|kise kehte hain|kya kehte hain|define karo|kya cheez hai)\b|\u0915\u094D\u092F\u093E (\u0939\u0948|\u0939\u094B\u0924\u093E \u0939\u0948|\u0939\u094B\u0924\u0940 \u0939\u0948|\u092E\u0924\u0932\u092C)/i,
  technicalConcept: /\b(kaise kaam karta hai|kaise kaam karti hai|kaise kaam karta|kaise banate hain|kab use karte|kyun use karte|kyun zaroori)\b|\u0915\u0948\u0938\u0947 (\u0915\u093E\u092E \u0915\u0930\u0924\u093E|\u0915\u093E\u092E \u0915\u0930\u0924\u0940|\u092C\u0928\u093E\u0924\u0947 \u0939\u0948\u0902)|\u0915\u094D\u092F\u093E\u0902 (\u091C\u093C\u0930\u0942\u0930\u0940|\u0907\u0938\u094D\u0924\u0947\u092E\u093E\u0932)/i,
  difference: /\b(antar kya|antar batao|farak kya|fark kya|difference kya|kya farak|kya fark|alag kaise|comparison batao)\b|(\u0905\u0902\u0924\u0930|\u092B\u093C\u0930\u094D\u0915|\u092B\u0930\u094D\u0915) \u0915\u094D\u092F\u093E/i,
  followup: /\b(aur batao|thoda aur|detail mein batao|detail me batao|elaborate karo|iske aage|aur kuch|example do|example batao)\b|(\u0914\u0930 \u092C\u0924\u093E\u0913|\u0925\u094B\u0921\u093C\u093E \u0914\u0930|\u0909\u0926\u093E\u0939\u0930\u0923 (\u0926\u094B|\u092C\u0924\u093E\u0913))/i
}

// "Tell me about your previous companies / work experience". Without this intent
// such questions fell through to general_factual, whose prompt carries NO resume —
// English versions were only rescued by the RAG keyword match on "experience" /
// "company", while Hindi ones ("pichle companies me kaam ka anubhav bataiye") got
// a generic, resume-free answer.
const WORK_EXPERIENCE = {
  english:
    /\b(work experience|professional experience|job experience|industry experience|(previous|past|last|current|former) (company|companies|job|jobs|role|roles|employer|employers|organi[sz]ations?|firm|workplace|position)|(where|which compan(y|ies)) (have |did |do )?you (work|worked)|compan(y|ies) you('ve| have)? worked|your (job |key |main )?(role and )?responsibilities|what (did|do) you do (at|in) your|your (\w+ ){0,2}experience|experience (at|in) your|years of experience)\b/i,
  // Words that, in an interview, only ever point at the candidate's own career.
  hinglishStrong:
    /\b(anubhav|anubhaw|tajurba|tajurbaa|naukri|naukari|(pichl[ie]|pichhl[ie]|purani|purane|pehle wali|pehli|last|previous|current|abhi wali) (company|companies|companiyon|companiyo|kampani|kampaniyon|kampaniyo|job|jobs|naukri|organi[sz]ation|role|firm|office))\b|अनुभव|तजुर्बा|नौकरी|(पिछली|पिछले|पुरानी|पुराने|पहले वाली|लास्ट|करंट) (कंपनी|कम्पनी|कंपनियों|कम्पनियों|कंपनियो|जॉब|नौकरी|ऑर्गनाइजेशन|ऑफिस|रोल|फर्म)/i,
  // A second-person pronoun + "kaam kiya / experience / zimmedari". Gated by
  // HOW_IT_WORKS below so "ye kaise kaam karte hain" stays a technical question.
  hinglishPersonal:
    /\b(aap|aapne|aapka|aapki|aapke|tum|tumne|tumhara|tumhari|apne|apni|apna)\b[\s\S]*?\b(kaam (kiya|kiye|karte|krte|karne|krne|kar rahe|kr rahe|kr rhe)|experience|responsibilit(y|ies)|zimmedari|zimmedariyan|jimmedari)\b|\b(kahan|kaha|kis company|kaunsi company|konsi company|kon si company|kaun si company)\b[\s\S]*?\bkaam\b|(आप|आपने|आपका|आपकी|आपके|तुम|तुमने|तुम्हारा|अपने|अपनी|अपना)[\s\S]*?(काम (किया|किए|किये|करते|करने|कर रहे)|experience|एक्सपीरियंस|ज़िम्मेदारी|जिम्मेदारी)|(कहाँ|कहां|किस कंपनी|किस कम्पनी)[\s\S]*?काम/i
}
const HOW_IT_WORKS = /\b(kaise|kese|kaisa) kaam\b|कैसे काम/i

// Coding is detected by an explicit coding REQUEST, not by a bare word: "code review
// process", "sort out a disagreement" or "class overlap" used to force a code block.
const CODING = {
  // "write a function…", "implement an LRU cache", "code this" at the start of the ask.
  request:
    /^(please |can you |could you |now |ok |okay |so )*(write|implement|code)\b|\b(leetcode|dsa|two sum|write (a |an |the )?(function|program|code|query|script|method|class)|write (some )?code|given an? (array|string|list|matrix|tree|graph|number|integer|linked list)|(in|using) sql)\b/i,
  // A classic DSA task: an operation applied to a data structure.
  task: /\b(reverse|merge|sort|rotate|detect|find|count|print|remove|search|traverse|flatten|serialize|check if|check whether)\b[\s\S]{0,40}\b(arrays?|strings?|linked lists?|binary trees?|trees?|graphs?|matri(x|ces)|integers?|numbers|lists?|stacks?|queues?|heaps?|substrings?|palindromes?|anagrams?|nodes?)\b/i
}

// System design needs a design ASK about a system, not just the word "scale",
// "distributed" or "architecture" (which a résumé project question also contains).
const SYSTEM_DESIGN =
  /\b(system design|high[- ]level design|low[- ]level design|hld|lld|how would you (design|architect)|rate limiter|load balancer|url shortener|consistent hashing|sharding strategy|design (a|an)\b[\w\s,-]{0,40}\b(system|service|cache|platform|app|application|api|database|queue|feed|shortener|limiter|pipeline|store|backend|chat|server|network|marketplace))\b/i

// HR / personal questions want a short, honest, human answer in the candidate's
// voice. Before this they fell into "definitional" ("What are your strengths?" starts
// with "what are") and got a technical, résumé-free lecture.
const HR_PERSONAL = {
  english:
    /\b((your|my) (\w+ )?(strengths?|weakness(es)?)|strengths? and weakness(es)?|salary|ctc|compensation|notice period|expected (pay|package)|why (do you want to|would you like to|should we|do you wish to) (join|work|hire)|why (this|our) (company|role|team|job)|why are you (leaving|looking|interested|switching)|why (do|did) you (leave|quit|switch)|where do you see yourself|(career|long[- ]term|short[- ]term) goals?|relocat\w*|night shifts?|rotational shifts?|work from (home|office)|remote work|hybrid work|hobbies|hobby|free time|questions for (us|me)|any questions|when can you (join|start)|joining date|what motivates you|your motivation|passionate about|why should we hire you|are you comfortable|are you willing|are you open to|your availability|gap in your (resume|career|education)|career gap|biggest achievement|greatest (achievement|accomplishment)|proud of|what do you know about (us|our company|this company)|how do you handle (stress|pressure|criticism|feedback|failure)|work[- ]life balance|describe yourself in)\b/i,
  hinglish:
    /\b(kamzori|kamjori|kamzoriyan|taakat|takat|(aapki|aapka|aapke|tumhari|tumhara|apni|apna) (\w+ ){0,2}strengths?|salary|ctc|notice period|(kyun|kyu|kyon|kyo) join|join (kyun|kyu|kyon|kyo)|(5|paanch|panch) saal (baad|me|mein)|relocate|shift (me|mein) kaam|night shift|ghar se kaam|hobby|hobbies|shauk|koi (sawal|sawaal|question)|kab (se )?join|motivate (karta|krta|karti|krti|karte|krte))\b|कमजोरी|कमज़ोरी|ताकत|ताक़त|सैलरी|वेतन|नोटिस पीरियड|क्यों जॉइन|जॉइन क्यों|शौक|पांच साल/i
}

// "What is your…" / "How do you…" asks how THIS candidate works, so it is answered
// first person from the résumé, not as a textbook definition.
const PERSONAL_ASK =
  /^(so |and |ok |okay )?(what is|what's|what are|what was|what were) your\b|\b(how do you|how did you|what did you|what do you do|walk me through how you|how have you)\b/i

// Language detection (Hindi/Hinglish vs the rest) lives in languagePolicy so there
// is ONE detector shared by the answer-language policy and this classifier. The
// HINDI_STRONG / HINDI_WEAK token lists moved there with it.

export function classifyIntent(query: string): IntentResult {
  const lower = query.toLowerCase().trim()

  // 1. Detect language via the shared detector. `isHindi` stays a binary flag
  // (consumed by answerPlanner and the intent routing below); it is now true iff
  // the shared per-utterance detector resolves the text to Hindi.
  const isHindi = detectUtteranceLanguage({ text: query }) === 'hi'

  // 2. Detect DSA / Coding problem
  const isCoding =
    CODING.request.test(lower) ||
    CODING.task.test(lower) ||
    /```[\s\S]*```/.test(query) ||
    HINGLISH.coding.test(query)

  if (isCoding) {
    return { intent: 'dsa_coding', isCoding: true, isHindi, requiresExample: false }
  }

  // 3. System Design
  if (SYSTEM_DESIGN.test(lower) || HINGLISH.systemDesign.test(query)) {
    return { intent: 'system_design', isCoding: false, isHindi, requiresExample: true }
  }

  // 4. Identity / Self Intro
  if (/\b(tell me about yourself|introduce yourself|who are you|your background|walk me through your resume)\b/i.test(lower) || HINGLISH.identity.test(query)) {
    return { intent: 'identity', isCoding: false, isHindi, requiresExample: false }
  }

  // 4b. HR / personal (strengths, salary, why this company, shifts, five years…)
  if (HR_PERSONAL.english.test(lower) || HR_PERSONAL.hinglish.test(query)) {
    return { intent: 'hr_personal', isCoding: false, isHindi, requiresExample: false }
  }

  // 5. Behavioral & Situational ("How would you handle...", "How would you do X as a Y", "Tell me about a time...")
  if (
    /\b(tell me about a time|how would you|as a\b.+\bhow\b|describe a situation|conflict|disagreement|mistake|failed|challenge you faced|what would you do)\b/i.test(lower) ||
    HINGLISH.behavioral.test(query)
  ) {
    return { intent: 'behavioral', isCoding: false, isHindi, requiresExample: false }
  }

  // 6. Project Deep Dive
  if (/\b(tell me (more )?about (your|the|this|that) ([\w-]+ ){0,4}projects?|walk me through (your|the|this) ([\w-]+ ){0,4}projects?|your recent project|what tech stack did you use|project experience|built in your project)\b/i.test(lower) || HINGLISH.project.test(query)) {
    return { intent: 'project_deepdive', isCoding: false, isHindi, requiresExample: true }
  }

  // 6b. Work experience / previous companies. Sits before "definitional" so
  // "aapka experience kya hai" is not flattened into a definition.
  if (
    WORK_EXPERIENCE.english.test(lower) ||
    WORK_EXPERIENCE.hinglishStrong.test(query) ||
    (!HOW_IT_WORKS.test(query) && WORK_EXPERIENCE.hinglishPersonal.test(query))
  ) {
    return { intent: 'work_experience', isCoding: false, isHindi, requiresExample: false }
  }

  // 6c. "What is your approach to…", "How do you ensure quality…": the candidate's
  // own practice, answered first person from the résumé.
  if (PERSONAL_ASK.test(lower)) {
    return { intent: 'behavioral', isCoding: false, isHindi, requiresExample: false }
  }

  // 7. Definitional ("What is X", "Define Y", "X kya hai")
  // "difference kya hai" also contains "kya hai", so comparisons are routed to
  // technical_concept below instead of being flattened into a definition.
  const isDifference = HINGLISH.difference.test(query)
  if (
    !isDifference &&
    (/^(what is|define|what do you mean by|what are|explain the concept of)\b/i.test(lower) ||
      /\b(definition|meaning of)\b/i.test(lower) ||
      HINGLISH.definitional.test(query))
  ) {
    return { intent: 'definitional', isCoding: false, isHindi, requiresExample: true }
  }

  // 8. Technical Concept ("How does X work", "Difference between A and B")
  if (
    /\b(how does|how do|difference between|vs|diff between|pros and cons|advantages|working of|how is)\b/i.test(lower) ||
    isDifference ||
    HINGLISH.technicalConcept.test(query)
  ) {
    return { intent: 'technical_concept', isCoding: false, isHindi, requiresExample: true }
  }

  // 9. Followup
  if (
    (/\b(why|can you elaborate|go deeper|tell me more|what else|give an edge case)\b/i.test(lower) && query.split(' ').length < 8) ||
    HINGLISH.followup.test(query)
  ) {
    return { intent: 'followup', isCoding: false, isHindi, requiresExample: false }
  }

  // Default
  return { intent: 'general_factual', isCoding: false, isHindi, requiresExample: false }
}
