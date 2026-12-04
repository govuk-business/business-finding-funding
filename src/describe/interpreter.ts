import type { Answers } from '../journey/answers'
import { QUESTIONS, validate } from '../journey/questions'

// The AI step. It reads a visitor's description of their business and fills
// in the standard answers from it. It never chooses, ranks or describes
// funding: the matching rules do that from the answers, and the visitor
// checks the answers first.

// What was read from the description, before it has been checked. Anything
// the visitor did not say is left out.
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

export interface Interpretation {
  // False if the text does not describe a business or what it needs funding
  // for.
  understood: boolean
  reading: Reading
}

export interface Interpreter {
  // True for the made-up version, so the page can say so.
  readonly madeUp: boolean
  // today is a date like 2026-12-02, for working out when funding is needed.
  interpret: (description: string, today: string) => Promise<Interpretation>
}

// The questions that can be answered from a description. Questions about
// where the business is are always asked, because a postcode can be looked up.
const READ_FROM_DESCRIPTION = ['sectors', 'purposes', 'amounts', 'timeframe', 'matchFunding', 'equity']

// Puts each answer through the same checks as its question page. An answer
// that fails is left out, so the visitor is asked that question instead.
// Nothing the AI step returns is trusted, including its types.
export function checkedAnswers (reading: Reading): Partial<Answers> {
  const answers: Record<string, string | string[]> = {}

  for (const question of QUESTIONS) {
    if (!READ_FROM_DESCRIPTION.includes(question.answer)) continue

    const value: unknown = (reading as Record<string, unknown>)[question.answer]
    const list: unknown[] = Array.isArray(value) ? value : [value]
    const values = [...new Set(list.filter((item): item is string => typeof item === 'string' && item !== ''))]

    if (values.length === 0 || values.length !== new Set(list).size) continue
    if (validate(question, values, {}) !== undefined) continue

    answers[question.answer] = question.multiple ? values : values[0]
  }
  return answers
}
