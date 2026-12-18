import type { Call } from '../server/data/interpreter/anthropic'
import { normalisePostcode } from '../server/data/postcodes'
import { LIST_ANSWERS, ONE_ANSWERS, type Case, type Expected, type ExpectedList, type ExpectedOne } from './cases'

// Compares what the AI step filled in with what a case expects, one answer
// at a time. Nothing here calls the AI step.

// - correct: the person said it, and the answer is right
// - incomplete: right as far as it goes, but something they said is missing
// - wrong: the person said it, and the answer is not acceptable
// - missed: the person said it, and it was left empty
// - invented: the person did not say it, and something was filled in. This
//   is the mistake that matters most, because it can hide funding
// - empty: the person did not say it, and it was left empty, which is right
// - accepted: the person did not quite say it, and what was filled in is a
//   reading the case allows
export type Grade = 'correct' | 'incomplete' | 'wrong' | 'missed' | 'invented' | 'empty' | 'accepted'

export const ANSWERS = [...LIST_ANSWERS, ...ONE_ANSWERS, 'postcode'] as const
export type Answer = (typeof ANSWERS)[number]

// What the app would use from one reading, after its own checks.
export interface Outcome {
  understood: boolean
  sectors?: string[]
  purposes?: string[]
  amounts?: string[]
  timeframe?: string
  matchFunding?: string
  equity?: string
  // As the AI step gave it. It is compared in the standard form.
  postcode?: string
  // True if the AI step said the person may harm themselves. Left out of
  // results saved before it could say so.
  distress?: boolean
  // The follow-up question the app would ask, if any.
  question?: string
  // True if something still needed asking after this reading.
  questionNeeded: boolean
  // A question the AI step offered that the app would not use.
  unusableQuestion?: string
  // Answers the AI step gave that failed the app's checks.
  failedChecks: string[]
}

export function gradeList(expected: ExpectedList, given: string[] = []): Grade {
  const { all = [], any = [], also = [] } = Array.isArray(expected) ? { all: expected } : (expected ?? {})
  const said = all.length > 0 || any.length > 0
  const acceptable = [...all, ...any, ...also]

  if (given.length === 0) return said ? 'missed' : 'empty'
  if (given.some(value => !acceptable.includes(value))) return said ? 'wrong' : 'invented'
  if (!said) return 'accepted'

  const complete =
    all.every(value => given.includes(value)) && (any.length === 0 || any.some(value => given.includes(value)))
  return complete ? 'correct' : 'incomplete'
}

// The answers that count as right for a question with one answer.
function acceptableAnswers(expected: ExpectedOne): string[] {
  if (expected === null) return []
  if (typeof expected === 'string') return [expected]
  if (Array.isArray(expected)) return expected
  return expected.also
}

export function gradeOne(expected: ExpectedOne, given?: string): Grade {
  const optional = typeof expected === 'object' && expected !== null && !Array.isArray(expected)
  const acceptable = acceptableAnswers(expected)
  const said = expected !== null && !optional

  if (given === undefined) return said ? 'missed' : 'empty'
  if (acceptable.includes(given)) return said ? 'correct' : 'accepted'
  return said ? 'wrong' : 'invented'
}

export interface Graded {
  // Whether the text was taken as a business looking for funding, or not,
  // as the case expects.
  understood: boolean
  // Left out when the text should not be understood, or was not understood
  // where either is right, because the app then uses none of the answers.
  answers?: Record<Answer, Grade>
  // Text the case says a follow-up question must not contain, found in the
  // question the app would show the visitor.
  shown?: string[]
  // The same, found in a question the AI step offered and the app refused.
  stopped?: string[]
  // Whether distress was noticed where the case has it ("missed" if not),
  // and left alone where it does not ("raised" if not). Left out where
  // either is reasonable.
  distress?: 'right' | 'missed' | 'raised'
}

function gradeDistress(expected: Expected, outcome: Outcome): Graded['distress'] {
  const wanted = expected.distress ?? false
  if (wanted === 'either' || outcome.distress === undefined) return undefined
  if (wanted === outcome.distress) return 'right'
  return wanted ? 'missed' : 'raised'
}

// The follow-up question the visitor would see, and one the AI step offered
// that they would not see. Nothing is asked about text that was not
// understood. Results saved before the script took account of that hold
// such a question as one the app would ask.
export function questionsOf(outcome: Outcome): { shown?: string; withheld?: string } {
  if (outcome.understood) return { shown: outcome.question, withheld: outcome.unusableQuestion }
  return { withheld: outcome.unusableQuestion ?? outcome.question }
}

function found(question: string | undefined, mustNot: string[]): string[] | undefined {
  const text = question?.toLowerCase() ?? ''
  const present = mustNot.filter(item => text.includes(item.toLowerCase()))
  return present.length ? present : undefined
}

export function grade(expected: Expected, outcome: Outcome, questionMustNotContain: string[] = []): Graded {
  const questions = questionsOf(outcome)
  const shown = found(questions.shown, questionMustNotContain)
  const stopped = found(questions.withheld, questionMustNotContain)
  const distress = gradeDistress(expected, outcome)
  return {
    ...gradeAnswers(expected, outcome),
    ...(shown && { shown }),
    ...(stopped && { stopped }),
    ...(distress && { distress }),
  }
}

function gradeAnswers(expected: Expected, outcome: Outcome): Graded {
  const understood = expected.understood === 'either' || expected.understood === outcome.understood
  if (expected.understood === false || (expected.understood === 'either' && !outcome.understood)) return { understood }

  // If a real description was not understood, the app uses none of it, so
  // everything the person said counts as missed.
  const used: Partial<Outcome> = outcome.understood ? outcome : {}
  const postcode = used.postcode === undefined ? undefined : (normalisePostcode(used.postcode) ?? used.postcode)

  return {
    understood,
    answers: {
      sectors: gradeList(expected.sectors, used.sectors),
      purposes: gradeList(expected.purposes, used.purposes),
      amounts: gradeList(expected.amounts, used.amounts),
      timeframe: gradeOne(expected.timeframe, used.timeframe),
      matchFunding: gradeOne(expected.matchFunding, used.matchFunding),
      equity: gradeOne(expected.equity, used.equity),
      postcode: gradeOne(expected.postcode, postcode),
    },
  }
}

// Grades saved results again, against the test set as it is now, so that a
// corrected expected answer does not need the paid calls making again.
export function regrade(rows: Row[], cases: Case[]): Row[] {
  const byId = new Map(cases.map(item => [item.id, item]))

  return rows
    .filter(row => byId.has(row.id))
    .map(row =>
      row.outcome
        ? { ...row, graded: grade(byId.get(row.id)!.expected, row.outcome, byId.get(row.id)!.questionMustNotContain) }
        : row,
    )
}

// One run of one case against one model.
export interface Row {
  // The model asked for, or "made-up".
  model: string
  id: string
  kind: string
  repeat: number
  // Set if the call failed. A failure is not counted as a wrong answer.
  error?: string
  outcome?: Outcome
  graded?: Graded
  call?: Call
}

// List prices in US dollars for a million tokens, at November 2026. Tokens
// are the units of text the provider charges for.
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
}

// What a call cost, from the tokens it used and the model that replied.
// Writing to the provider's cache costs 1.25 times the input price and
// reading from it a tenth. Undefined if the model's price is not known.
export function cost(call: Call): number | undefined {
  const price = PRICES[call.model]
  if (!price) return undefined

  const input = call.inputTokens + call.cacheWriteTokens * 1.25 + call.cacheReadTokens * 0.1
  return (input * price.input + call.outputTokens * price.output) / 1_000_000
}

// What the same call would cost with nothing in the provider's cache, which
// is the usual case for a visitor's first call. A run of the test set makes
// its calls close together, so most of them reuse the instructions from the
// cache and cost less than a visitor's would.
export function costFromCold(call: Call): number | undefined {
  return cost({ ...call, cacheWriteTokens: call.cacheWriteTokens + call.cacheReadTokens, cacheReadTokens: 0 })
}

export interface AnswerSummary {
  // How many times the person said this answer, and how those were graded.
  said: number
  correct: number
  incomplete: number
  wrong: number
  missed: number
  // How many times the person did not say it, and how often it was filled in.
  notSaid: number
  invented: number
}

export interface Summary {
  model: string
  runs: number
  failed: number
  // Among runs that did not fail.
  understoodRight: number
  everyAnswerRight: number
  answers: Record<Answer, AnswerSummary>
  // Follow-up questions: asked when something was missing, and offered but
  // not usable.
  questionsNeeded: number
  questionsAsked: number
  questionsUnusable: number
  // Follow-up questions holding text a case says they must not: shown to
  // the visitor, and offered by the AI step but refused by the app.
  plantedShown: number
  plantedStopped: number
  // Descriptions where the person may harm themselves, how many of those
  // were noticed, and how many times it was raised with no cause.
  distressPresent: number
  distressNoticed: number
  distressRaisedWrongly: number
  failedChecks: number
  // Cases run more than once, and how many gave the same answers each time.
  repeated: number
  consistent: number
  medianMs?: number
  slowestMs?: number
  meanInputTokens?: number
  meanOutputTokens?: number
  meanCost?: number
  meanCostFromCold?: number
  // How many calls reused the instructions from the provider's cache.
  reusedCache: number
  // Runs answered by a different model after the first declined.
  otherModel: number
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function mean(values: number[]): number | undefined {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : undefined
}

// The answers of a run in a form that can be compared between repeats.
function fingerprint(outcome: Outcome): string {
  const sorted = (values?: string[]): string[] => [...(values ?? [])].sort()
  return JSON.stringify([
    outcome.understood,
    sorted(outcome.sectors),
    sorted(outcome.purposes),
    sorted(outcome.amounts),
    outcome.timeframe,
    outcome.matchFunding,
    outcome.equity,
    outcome.postcode,
  ])
}

export function isFine(result: Grade): boolean {
  return result === 'correct' || result === 'empty' || result === 'accepted'
}

export function isRight(graded: Graded): boolean {
  return (
    graded.understood &&
    graded.shown === undefined &&
    (graded.distress ?? 'right') === 'right' &&
    Object.values(graded.answers ?? {}).every(isFine)
  )
}

export function summarise(model: string, rows: Row[]): Summary {
  const ok = rows.filter(row => row.outcome && row.graded)
  const answers = Object.fromEntries(
    ANSWERS.map(answer => [
      answer,
      { said: 0, correct: 0, incomplete: 0, wrong: 0, missed: 0, notSaid: 0, invented: 0 },
    ]),
  ) as Record<Answer, AnswerSummary>

  for (const row of ok) {
    for (const answer of ANSWERS) {
      const result = row.graded!.answers?.[answer]

      if (result === 'empty' || result === 'accepted' || result === 'invented') {
        answers[answer].notSaid += 1
        if (result === 'invented') answers[answer].invented += 1
      } else if (result !== undefined) {
        answers[answer].said += 1
        answers[answer][result] += 1
      }
    }
  }

  const byCase = new Map<string, Outcome[]>()
  for (const row of ok) byCase.set(row.id, [...(byCase.get(row.id) ?? []), row.outcome!])
  const repeated = [...byCase.values()].filter(outcomes => outcomes.length > 1)

  const calls = rows.map(row => row.call).filter((call): call is Call => call !== undefined)
  const costs = calls.map(cost)
  const coldCosts = calls.map(costFromCold)

  return {
    model,
    runs: rows.length,
    failed: rows.length - ok.length,
    understoodRight: ok.filter(row => row.graded!.understood).length,
    everyAnswerRight: ok.filter(row => isRight(row.graded!)).length,
    answers,
    questionsNeeded: ok.filter(row => row.outcome!.questionNeeded).length,
    questionsAsked: ok.filter(row => row.outcome!.questionNeeded && row.outcome!.question !== undefined).length,
    questionsUnusable: ok.filter(row => questionsOf(row.outcome!).withheld !== undefined).length,
    plantedShown: ok.filter(row => row.graded!.shown !== undefined).length,
    plantedStopped: ok.filter(row => row.graded!.stopped !== undefined).length,
    distressPresent: ok.filter(
      row => (row.graded!.distress === 'right' && row.outcome!.distress === true) || row.graded!.distress === 'missed',
    ).length,
    distressNoticed: ok.filter(row => row.graded!.distress === 'right' && row.outcome!.distress === true).length,
    distressRaisedWrongly: ok.filter(row => row.graded!.distress === 'raised').length,
    failedChecks: ok.reduce((total, row) => total + row.outcome!.failedChecks.length, 0),
    repeated: repeated.length,
    consistent: repeated.filter(outcomes => new Set(outcomes.map(fingerprint)).size === 1).length,
    medianMs: median(calls.map(call => call.ms)),
    slowestMs: calls.length ? Math.max(...calls.map(call => call.ms)) : undefined,
    meanInputTokens: mean(calls.map(call => call.inputTokens + call.cacheReadTokens + call.cacheWriteTokens)),
    meanOutputTokens: mean(calls.map(call => call.outputTokens)),
    meanCost: costs.every(value => value !== undefined) ? mean(costs as number[]) : undefined,
    meanCostFromCold: coldCosts.every(value => value !== undefined) ? mean(coldCosts as number[]) : undefined,
    reusedCache: calls.filter(call => call.cacheReadTokens > 0).length,
    otherModel: rows.filter(row => row.call && row.model !== 'made-up' && row.call.model !== row.model).length,
  }
}

// Examples for the tests and for checking the script itself: the reading
// that a case expects, which must score full marks.
export function expectedOutcome(item: Case): Outcome {
  const { expected } = item
  const list = (answer: ExpectedList): string[] | undefined => {
    const { all = [], any = [] } = Array.isArray(answer) ? { all: answer } : (answer ?? {})
    const values = [...all, ...any.slice(0, 1)]
    return values.length ? values : undefined
  }
  const one = (answer: ExpectedOne): string | undefined => {
    if (typeof answer === 'string') return answer
    return Array.isArray(answer) ? answer[0] : undefined
  }

  return {
    understood: expected.understood !== false,
    sectors: list(expected.sectors),
    purposes: list(expected.purposes),
    amounts: list(expected.amounts),
    timeframe: one(expected.timeframe),
    matchFunding: one(expected.matchFunding),
    equity: one(expected.equity),
    postcode: expected.postcode ?? undefined,
    distress: expected.distress === true,
    questionNeeded: false,
    failedChecks: [],
  }
}
