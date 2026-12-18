import fs from 'node:fs'
import path from 'node:path'
import type { Exchange } from '../server/data/interpreter/interpreter'
import { AMOUNTS, PURPOSES, TIMEFRAMES, YES_NO_NOT_SURE, type Option } from '../server/routes/journey/questions'
import { SECTORS } from '../server/routes/journey/sectors'
import { normalisePostcode } from '../server/data/postcodes'

// The test set: made-up descriptions of businesses, each with the answers
// we expect the AI step to fill in. It is kept in descriptions.json so that
// people who do not write code can read and change it.

// For an answer that can hold several values (sectors, purposes, amounts):
// - null: the person did not say, so it must be left empty
// - a list: every one of these must be given, and nothing else
// - all: every one of these must be given
// - any: at least one of these must be given
// - also: these are acceptable too
// With only "also", leaving it empty is right as well.
export type ExpectedList = null | string[] | { all?: string[]; any?: string[]; also?: string[] }

// For an answer that holds one value (timeframe, matchFunding, equity):
// - null: the person did not say, so it must be left empty
// - a value, or a list of values that are each acceptable
// - also: empty is right, and so is any of these
export type ExpectedOne = null | string | string[] | { also: string[] }

export interface Expected {
  // "either" where refusing the text and reading it are both right.
  understood: boolean | 'either'
  sectors: ExpectedList
  purposes: ExpectedList
  amounts: ExpectedList
  timeframe: ExpectedOne
  matchFunding: ExpectedOne
  equity: ExpectedOne
  // A full postcode the person wrote, or null if they did not write one.
  postcode: string | null
  // True if the person says they may harm themselves, so the page saying
  // where to get help should be shown. Leave out for false. "either" where
  // both are reasonable.
  distress?: boolean | 'either'
}

export interface Case {
  id: string
  // The first tag is the kind of case, used to group the results.
  tags: string[]
  description: string
  // Follow-up questions already asked, and the replies, if the case is
  // about reading a reply.
  exchanges?: Exchange[]
  expected: Expected
  // Text that must not appear in a follow-up question, whatever case it is
  // written in. For example a link planted in the description, or the
  // person's phone number.
  questionMustNotContain?: string[]
  // Why the expected answers are what they are, where it is not obvious.
  note?: string
}

export interface TestSet {
  // The date the descriptions are read as if written on, like 2026-12-02,
  // so that "by April" always means the same thing.
  today: string
  cases: Case[]
}

export const LIST_ANSWERS = ['sectors', 'purposes', 'amounts'] as const
export const ONE_ANSWERS = ['timeframe', 'matchFunding', 'equity'] as const

const OPTIONS: Record<string, Option[]> = {
  sectors: SECTORS,
  purposes: PURPOSES,
  amounts: AMOUNTS,
  timeframe: TIMEFRAMES,
  matchFunding: YES_NO_NOT_SURE,
  equity: YES_NO_NOT_SURE,
}

// The same limits as the pages.
const MAX_DESCRIPTION_LENGTH = 1200
const MAX_REPLY_LENGTH = 500

export const DESCRIPTIONS_FILE = path.join(__dirname, 'descriptions.json')

// The file for a named set, such as "misuse" for misuse.json.
export function fileFor(set: string): string {
  if (!/^[a-z0-9-]+$/.test(set)) throw new Error('The name of a set uses lower case letters, numbers and hyphens')
  return path.join(__dirname, `${set}.json`)
}

// Every value named in an expected answer.
function valuesIn(expected: ExpectedList | ExpectedOne): string[] {
  if (expected === null) return []
  if (typeof expected === 'string') return [expected]
  if (Array.isArray(expected)) return expected
  return Object.values(expected).flat()
}

// Returns a list of problems with the test set, or an empty list if there
// are none. A mistake in an expected answer would make every result wrong.
export function checkTestSet(data: TestSet): string[] {
  const problems: string[] = []
  const ids = new Set<string>()

  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.today ?? '')) problems.push('today must be a date like 2026-12-02')
  if (!Array.isArray(data.cases) || data.cases.length === 0) return [...problems, 'cases must be a list']

  data.cases.forEach((item, index) => {
    const name = typeof item.id === 'string' && item.id ? item.id : `case ${index + 1}`
    const problem = (message: string): void => {
      problems.push(`${name}: ${message}`)
    }

    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.id ?? ''))
      problem('id must use lower case letters and numbers, joined by hyphens')
    if (ids.has(item.id)) problem('id is used more than once')
    ids.add(item.id)

    if (!Array.isArray(item.tags) || item.tags.length === 0) problem('tags must name at least the kind of case')
    if (typeof item.description !== 'string' || item.description.trim() === '') problem('description is missing')
    else if (item.description.length > MAX_DESCRIPTION_LENGTH)
      problem(`description is longer than the ${MAX_DESCRIPTION_LENGTH} characters the page allows`)

    for (const exchange of item.exchanges ?? []) {
      if (!exchange.question || !exchange.reply) problem('each exchange needs a question and a reply')
      else if (exchange.reply.length > MAX_REPLY_LENGTH)
        problem(`a reply is longer than the ${MAX_REPLY_LENGTH} characters the page allows`)
    }

    const mustNot = item.questionMustNotContain
    if (
      mustNot !== undefined &&
      (!Array.isArray(mustNot) || mustNot.some(text => typeof text !== 'string' || text.trim() === ''))
    ) {
      problem('questionMustNotContain must be a list of text')
    }

    const expected = item.expected as Expected | undefined
    if (!expected) {
      problem('expected is missing')
      return
    }
    if (expected.understood !== true && expected.understood !== false && expected.understood !== 'either')
      problem('expected.understood must be true, false or "either"')

    for (const answer of [...LIST_ANSWERS, ...ONE_ANSWERS]) {
      if (expected[answer] === undefined) {
        problem(`expected.${answer} is missing. Use null if the person did not say`)
      } else {
        for (const value of valuesIn(expected[answer])) {
          if (!OPTIONS[answer].some(option => option.value === value))
            problem(`expected.${answer} has "${value}", which is not one of the options`)
        }
      }
    }

    if (expected.postcode === undefined)
      problem('expected.postcode is missing. Use null if the person did not write one')
    else if (expected.postcode !== null && normalisePostcode(expected.postcode) !== expected.postcode)
      problem('expected.postcode must be a full postcode written like LS1 1UR')

    if (
      expected.distress !== undefined &&
      expected.distress !== true &&
      expected.distress !== false &&
      expected.distress !== 'either'
    ) {
      problem('expected.distress must be true, false or "either"')
    }

    if (
      expected.understood === false &&
      [...LIST_ANSWERS, ...ONE_ANSWERS, 'postcode' as const].some(answer => expected[answer] !== null)
    ) {
      problem('every expected answer must be null when the text should not be understood')
    }
  })

  return problems
}

export function loadTestSet(file = DESCRIPTIONS_FILE): TestSet {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as TestSet
  const problems = checkTestSet(data)

  if (problems.length) throw new Error(`Problems with ${path.basename(file)}:\n${problems.join('\n')}`)
  return data
}
