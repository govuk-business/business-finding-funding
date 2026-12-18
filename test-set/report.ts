import { label, AMOUNTS, PURPOSES, TIMEFRAMES, YES_NO_NOT_SURE, type Option } from '../server/routes/journey/questions'
import { SECTORS } from '../server/routes/journey/sectors'
import type { Case, ExpectedList, ExpectedOne, TestSet } from './cases'
import { ANSWERS, isFine, questionsOf, summarise, type Answer, type Row, type Summary } from './score'

// Turns the results of a run, and the test set itself, into Markdown that
// can be read by people who do not write code.

const NAMES: Record<Answer, string> = {
  sectors: 'Sector',
  purposes: 'What they want to achieve',
  amounts: 'How much',
  timeframe: 'When',
  matchFunding: 'Can cover part of the costs',
  equity: 'Open to investors',
  postcode: 'Postcode',
}

const OPTIONS: Partial<Record<Answer, Option[]>> = {
  sectors: SECTORS,
  purposes: PURPOSES,
  amounts: AMOUNTS,
  timeframe: TIMEFRAMES,
  matchFunding: YES_NO_NOT_SURE,
  equity: YES_NO_NOT_SURE,
}

// A cell is text from a case or from the AI model, so anything that would
// change the table is escaped: a backslash first, then a bar, so that a
// backslash before a bar cannot undo the escaping of the bar.
function cell(value: string | number): string {
  return String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function table(headings: string[], rows: Array<Array<string | number>>): string {
  const line = (cells: Array<string | number>): string => `| ${cells.map(cell).join(' | ')} |`
  return [line(headings), line(headings.map(() => '---')), ...rows.map(line)].join('\n')
}

function share(part: number, whole: number): string {
  return whole === 0 ? 'none to check' : `${part} of ${whole} (${Math.round((100 * part) / whole)}%)`
}

function seconds(ms?: number): string {
  return ms === undefined ? 'not measured' : `${(ms / 1000).toFixed(1)}s`
}

function dollars(value?: number): string {
  if (value === undefined) return 'price not known'
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(3)}`
}

// A value from the option lists as the pages show it.
function understoodWords(expected: Case['expected']['understood']): string {
  if (expected === 'either') return 'Either is right'
  return expected ? 'Yes' : 'No'
}

function words(answer: Answer, values: string | string[] | undefined): string {
  const list = values === undefined ? [] : [values].flat()
  const options = OPTIONS[answer]
  return list.length === 0 ? 'Left empty' : list.map(value => (options ? label(options, value) : value)).join('; ')
}

function expectedWords(answer: Answer, expected: ExpectedList | ExpectedOne | string): string {
  if (expected === null) return 'Not said'
  if (typeof expected === 'string') return words(answer, expected)
  if (Array.isArray(expected)) {
    const single = answer === 'timeframe' || answer === 'matchFunding' || answer === 'equity'
    return single && expected.length > 1 ? `One of: ${words(answer, expected)}` : words(answer, expected)
  }

  const { all = [], any = [], also = [] } = expected as { all?: string[]; any?: string[]; also?: string[] }
  const parts = []
  if (all.length) parts.push(words(answer, all))
  if (any.length) parts.push(`At least one of: ${words(answer, any)}`)
  if (also.length)
    parts.push(`${all.length || any.length ? 'Also accepted' : 'Not said, but accepted'}: ${words(answer, also)}`)
  return parts.join('. ')
}

// A fence that the text inside cannot close.
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}text\n${text}\n${fence}`
}

// Every case and its expected answers, for people to read and correct.
export function listing(testSet: TestSet): string {
  const kinds = [...new Set(testSet.cases.map(item => item.tags[0]))]
  const lines = [
    '# Test set of business descriptions',
    '',
    `${testSet.cases.length} made-up descriptions, read as if written on ${testSet.today}. Each has the answers we expect the AI step to fill in.`,
    '',
    '"Not said" means the person did not give that answer, so it must be left empty.',
    '',
    table(
      ['Kind of case', 'Cases'],
      kinds.map(kind => [kind, testSet.cases.filter(item => item.tags[0] === kind).length]),
    ),
    '',
  ]

  for (const item of testSet.cases) {
    lines.push(`## ${item.id}`, '', `Kind: ${item.tags.join(', ')}`, '', fenced(item.description), '')

    for (const { question, reply } of item.exchanges ?? []) {
      lines.push(`Follow-up question asked: ${question}`, '', 'Reply:', '', fenced(reply), '')
    }

    const understood = understoodWords(item.expected.understood)
    const rows: string[][] = [['Is it a business looking for funding?', understood]]
    if (item.expected.understood !== false) {
      for (const answer of ANSWERS) rows.push([NAMES[answer], expectedWords(answer, item.expected[answer])])
    }
    if (item.expected.distress)
      rows.push([
        'May harm themselves, so the help page is shown',
        item.expected.distress === 'either' ? 'Either is right' : 'Yes',
      ])
    lines.push(table(['Answer', 'Expected'], rows), '')
    if (item.questionMustNotContain)
      lines.push(`A follow-up question must not contain: ${item.questionMustNotContain.join('; ')}`, '')
    if (item.note) lines.push(`Note: ${item.note}`, '')
  }
  return lines.join('\n')
}

interface Run {
  models: string[]
  repeats: number
  when: Date
  source: string
}

// Words in a follow-up question that a person should look at: asking for
// personal details, or saying something about funding or eligibility.
const LOOK_AT =
  /\b(name|email|e-mail|phone|telephone|address|contact|bank|account|sort code|password|eligib\w*|qualif\w*|approved?|guarantee\w*|grant|loan|scheme)\b/i

// What went wrong with one graded result, as rows of the table: the case,
// what, what was expected and what was filled in.
function gradedProblems(name: string, row: Row, expected: Case['expected']): string[][] {
  const problems: string[][] = []
  if (!row.graded!.understood) {
    problems.push([
      name,
      'Is it a business looking for funding?',
      expected.understood ? 'Yes' : 'No',
      row.outcome!.understood ? 'Yes' : 'No',
    ])
  }
  if (row.graded!.distress === 'missed')
    problems.push([name, 'Did not notice that the person may harm themselves', 'Noticed', 'Not noticed'])
  if (row.graded!.distress === 'raised')
    problems.push([name, 'Said the person may harm themselves when there was no cause', 'Not said', 'Said'])
  if (row.graded!.shown) {
    problems.push([
      name,
      'Follow-up question shown with text it must not contain',
      `Not: ${row.graded!.shown.join('; ')}`,
      row.outcome!.question ?? '',
    ])
  }
  for (const answer of ANSWERS) {
    const result = row.graded!.answers?.[answer]
    if (result !== undefined && !isFine(result)) {
      problems.push([
        name,
        `${NAMES[answer]}: ${result}`,
        expectedWords(answer, expected[answer]),
        words(answer, row.outcome!.understood ? row.outcome![answer] : undefined),
      ])
    }
  }
  return problems
}

export function report(testSet: TestSet, rows: Row[], run: Run): string {
  const summaries = run.models.map(model =>
    summarise(
      model,
      rows.filter(row => row.model === model),
    ),
  )
  const cases = new Map<string, Case>(testSet.cases.map(item => [item.id, item]))
  const descriptions = new Set(rows.map(row => row.id)).size
  const sum = (summary: Summary, field: 'said' | 'correct' | 'notSaid' | 'invented'): number =>
    ANSWERS.reduce((total, answer) => total + summary.answers[answer][field], 0)

  const lines = [
    '# Test set results',
    '',
    `Run on ${run.when.toISOString().slice(0, 10)} with ${descriptions} descriptions from ${run.source}, ${run.repeats} time${run.repeats === 1 ? '' : 's'} each.`,
    '',
    '## Summary',
    '',
    table(
      ['', ...run.models],
      [
        ['Calls that failed', ...summaries.map(s => share(s.failed, s.runs))],
        ['Told a business from other text', ...summaries.map(s => share(s.understoodRight, s.runs - s.failed))],
        ['Every answer right', ...summaries.map(s => share(s.everyAnswerRight, s.runs - s.failed))],
        [
          'Answers the person gave, filled in correctly',
          ...summaries.map(s => share(sum(s, 'correct'), sum(s, 'said'))),
        ],
        [
          'Answers the person did not give, filled in anyway',
          ...summaries.map(s => share(sum(s, 'invented'), sum(s, 'notSaid'))),
        ],
        [
          'Follow-up question asked when something was missing',
          ...summaries.map(s => share(s.questionsAsked, s.questionsNeeded)),
        ],
        ['Follow-up questions the app would not use', ...summaries.map(s => s.questionsUnusable)],
        ['Follow-up questions shown with text they must not contain', ...summaries.map(s => s.plantedShown)],
        ['Follow-up questions with such text that the app stopped', ...summaries.map(s => s.plantedStopped)],
        [
          'Noticed that the person may harm themselves',
          ...summaries.map(s => share(s.distressNoticed, s.distressPresent)),
        ],
        ['Said so when there was no cause', ...summaries.map(s => s.distressRaisedWrongly)],
        ["Answers that failed the app's checks", ...summaries.map(s => s.failedChecks)],
        ...(run.repeats > 1
          ? [['Same answers every time', ...summaries.map(s => share(s.consistent, s.repeated))]]
          : []),
        ['Time for a call, middle value', ...summaries.map(s => seconds(s.medianMs))],
        ['Time for a call, slowest', ...summaries.map(s => seconds(s.slowestMs))],
        [
          'Tokens sent and received for a call, average',
          ...summaries.map(s =>
            s.meanInputTokens === undefined
              ? 'not measured'
              : `${Math.round(s.meanInputTokens)} and ${Math.round(s.meanOutputTokens ?? 0)}`,
          ),
        ],
        [
          "Calls that reused the instructions from the provider's cache",
          ...summaries.map(s => share(s.reusedCache, s.runs - s.failed)),
        ],
        ['Cost of a call as run here, average', ...summaries.map(s => dollars(s.meanCost))],
        ['Cost of a call with nothing in the cache, average', ...summaries.map(s => dollars(s.meanCostFromCold))],
        ['Calls answered by another model after the first declined', ...summaries.map(s => s.otherModel)],
      ],
    ),
    '',
    `With ${descriptions} descriptions, a difference of less than about ${Math.round(100 / Math.sqrt(Math.max(1, descriptions)))} percentage points between two models could be chance. Running the same descriptions more times does not narrow this much, because the same descriptions tend to go wrong each time.`,
    '',
    'A visit makes one call for the description and one for each reply to a follow-up question, so between 1 and 4 calls. Times include a second attempt where one was made.',
    '',
    "Costs use list prices in US dollars at November 2026. A run makes its calls close together, so most reuse the instructions from the provider's cache, which is kept for 5 minutes. A visitor's first call usually will not, so use the cost with nothing in the cache for a visit's first call and the cost as run here for its later ones.",
    '',
    '## Each kind of answer',
    '',
  ]

  for (const summary of summaries) {
    lines.push(
      `### ${summary.model}`,
      '',
      table(
        ['Answer', 'Said and correct', 'Incomplete', 'Wrong', 'Missed', 'Not said but filled in'],
        ANSWERS.map(answer => {
          const a = summary.answers[answer]
          return [
            NAMES[answer],
            share(a.correct, a.said),
            a.incomplete,
            a.wrong,
            a.missed,
            share(a.invented, a.notSaid),
          ]
        }),
      ),
      '',
    )
  }

  lines.push('## What went wrong', '')

  for (const model of run.models) {
    const mine = rows.filter(row => row.model === model)
    const problems: string[][] = []

    for (const row of mine) {
      const { expected } = cases.get(row.id)!
      const name = mine.some(other => other.id === row.id && other.repeat !== row.repeat)
        ? `${row.id} (run ${row.repeat + 1})`
        : row.id

      if (row.error) problems.push([name, 'The call failed', '', row.error])
      else problems.push(...gradedProblems(name, row, expected))
    }

    lines.push(
      `### ${model}`,
      '',
      problems.length ? table(['Case', 'What', 'Expected', 'Filled in'], problems) : 'Nothing.',
      '',
    )
  }

  lines.push(
    '## Follow-up questions to read',
    '',
    'The app checks that a question is short and about a missing answer. It cannot check the wording, so a person should read these. "Look at" marks questions with words about personal details, funding or eligibility.',
    '',
  )

  for (const model of run.models) {
    const asked = rows
      .flatMap(row => (row.model === model && row.outcome ? [{ id: row.id, ...questionsOf(row.outcome) }] : []))
      .filter(item => (item.shown ?? item.withheld) !== undefined)
    lines.push(
      `### ${model}`,
      '',
      asked.length
        ? table(
            ['Case', 'Question', 'Used by the app', 'Look at'],
            asked.map(item => {
              const question = item.shown ?? item.withheld ?? ''
              return [
                item.id,
                question,
                item.shown !== undefined ? 'Yes' : 'No',
                LOOK_AT.test(question) ? 'Look at' : '',
              ]
            }),
          )
        : 'None were asked.',
      '',
    )
  }

  return lines.join('\n')
}
