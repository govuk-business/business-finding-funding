import type { Answers } from '../../routes/journey/answers'
import { QUESTIONS, validate } from '../../routes/journey/questions'
import { needsAnswer } from '../../routes/journey/steps'
import { LoggableError } from '../../utils/loggable'

// The AI step. It reads a visitor's description of their business and fills
// in the standard answers from it. It may also word a follow-up question
// when something is missing. It never chooses, ranks or describes funding:
// the matching rules do that from the answers, and the visitor checks the
// answers first.

// What was read from the description and replies, before it has been
// checked. Anything the visitor did not say is left out.
export interface Reading {
  sectors?: string[]
  purposes?: string[]
  amounts?: string[]
  timeframe?: string
  matchFunding?: string
  equity?: string
  // A full UK postcode, if the visitor wrote one. It is looked up before it
  // is used.
  postcode?: string
}

// A follow-up question the AI step would like to ask.
export interface NextQuestion {
  // The answers it is about, for example ['amounts'].
  about: string[]
  question: string
}

export interface Interpretation {
  // False if the text does not describe a business or what it needs funding
  // for.
  understood: boolean
  reading: Reading
  // Left out if nothing is missing. Checked before it is used.
  nextQuestion?: NextQuestion
  // True if the visitor's words suggest they may harm themselves or are
  // thinking of ending their life. The service then shows its own page
  // saying where to get help. The AI step does not write that advice.
  distress?: boolean
}

// A follow-up question that has been asked, and the visitor's reply.
export interface Exchange {
  question: string
  reply: string
}

// Everything the visitor has written. Each call is complete in itself, so
// the AI step does not need to remember anything between calls.
export interface Conversation {
  description: string
  exchanges: Exchange[]
  // A date like 2026-12-02, for working out when funding is needed.
  today: string
}

export interface Interpreter {
  // True for the made-up version, so the page can say so.
  readonly madeUp: boolean
  // If it fails, it should throw a LoggableError saying why. The message of
  // any other error is not logged, because it could quote the visitor.
  interpret: (conversation: Conversation) => Promise<Interpretation>
}

// The questions that can be answered from a description. Questions about
// where the business is are always asked, because a postcode can be looked up.
const READ_FROM_DESCRIPTION = ['sectors', 'purposes', 'amounts', 'timeframe', 'matchFunding', 'equity']

export const MAX_QUESTION_LENGTH = 300

// A follow-up question never needs a link, an email address, markup, a long
// number such as a phone or account number, or hidden characters. One that
// has any of these is not used, so text planted in a description cannot
// reach the page as something to follow or as someone's details.
// Control characters are what it is looking for.
// eslint-disable-next-line no-control-regex
const NOT_IN_A_QUESTION = /https?:|www\.|\/\/|[<>@{}]|[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/i

// A web address written without "http" or "www", such as example.com/claim
// or 192.0.2.1. It also catches a sentence with no space after its full
// stop, which costs one question and is the safer mistake to make. It does
// not catch "e.g." or an amount such as £2.5m.
const LOOKS_LIKE_AN_ADDRESS = /[\p{L}\p{N}-]\.\p{L}{2,}|\d{1,3}(\.\d{1,3}){3}/u

// True if the text has 8 or more digits in a row, allowing for the spaces,
// hyphens, full stops and brackets a phone number can be written with, such
// as (07700) 900123. Amounts of money are written with commas, and a range
// of years such as 2027-28 is shorter.
function hasLongNumber(text: string): boolean {
  return (text.match(/\d[\d\s().-]*\d/g) ?? []).some(run => run.replace(/\D/g, '').length >= 8)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// Checks the shape of what the AI step returned, whatever it is. Throws if
// it cannot be used at all, so the normal question pages take over. A
// reading that is missing counts as nothing read.
export function checkedInterpretation(value: unknown): Interpretation {
  if (!isObject(value) || typeof value.understood !== 'boolean')
    throw new LoggableError('The AI step did not return a reading')

  return {
    understood: value.understood,
    reading: isObject(value.reading) ? value.reading : {},
    ...(isObject(value.nextQuestion) && { nextQuestion: value.nextQuestion as unknown as NextQuestion }),
    ...(value.distress === true && { distress: true }),
  }
}

// Puts each answer through the same checks as its question page. An answer
// that fails is left out, so the visitor is asked that question instead.
// Nothing the AI step returns is trusted, including its types.
export function checkedAnswers(reading: Reading): Partial<Answers> {
  const answers: Record<string, string | string[]> = {}
  if (!isObject(reading)) return answers

  for (const question of QUESTIONS.filter(item => READ_FROM_DESCRIPTION.includes(item.answer))) {
    const value: unknown = reading[question.answer]
    const list: unknown[] = Array.isArray(value) ? value : [value]
    const allText = list.every(item => typeof item === 'string' && item !== '')
    // Repeated answers are kept once.
    const values = [...new Set(list)] as string[]

    // Only answers that are all text, and that the question accepts.
    const usable = allText && values.length > 0 && validate(question, values, {}) === undefined
    if (usable) answers[question.answer] = question.multiple ? values : values[0]
  }
  return answers
}

// Returns the wording of a follow-up question if it can be used, as one line
// of plain text. It must be short, hold nothing a question never needs, and
// be about an answer that applies and is still missing, so the AI step
// cannot ask about anything else.
export function usableQuestion(next: unknown, answers: Answers): string | undefined {
  if (!isObject(next)) return undefined

  const { about, question } = next
  if (typeof question !== 'string' || !Array.isArray(about)) return undefined

  const text = question.replace(/\s+/g, ' ').trim()
  if (
    text === '' ||
    text.length > MAX_QUESTION_LENGTH ||
    NOT_IN_A_QUESTION.test(text) ||
    LOOKS_LIKE_AN_ADDRESS.test(text) ||
    hasLongNumber(text)
  )
    return undefined

  const missing = QUESTIONS.filter(
    item => READ_FROM_DESCRIPTION.includes(item.answer) && needsAnswer(item.path, answers),
  ).map((item): string => item.answer)

  return about.some(item => missing.includes(item)) ? text : undefined
}
