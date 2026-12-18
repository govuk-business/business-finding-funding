import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { anthropicClient, AnthropicInterpreter, DEFAULT_MODEL, type Call } from '../server/data/interpreter/anthropic'
import {
  checkedAnswers,
  checkedInterpretation,
  usableQuestion,
  type Interpreter,
} from '../server/data/interpreter/interpreter'
import MadeUpInterpreter from '../server/data/interpreter/madeUp'
import type { Answers } from '../server/routes/journey/answers'
import { tidy } from '../server/routes/journey/steps'
import { DESCRIPTIONS_FILE, fileFor, loadTestSet, type Case, type TestSet } from './cases'
import { listing, report } from './report'
import { grade, regrade, type Outcome, type Row } from './score'

// Runs the test set of business descriptions through the AI step and
// reports how well it did. See "The test set" in the README.
//
// It calls the same code as the pages: the AI step, then the app's own
// checks on what comes back. With a real model it makes one paid call for
// each description, each time it is repeated, for each model.

const HELP = `Usage: npm run describe:test-set -- [options]

  --set misuse     The set to run: misuse.json. Leave out for descriptions.json
  --model a,b      The models to compare. Leave out for ${DEFAULT_MODEL}
  --repeat 3       Run each description this many times, to see how much the answers vary
  --only id,id     Run only these cases
  --kind clear     Run only cases of this kind (their first tag)
  --concurrency 3  How many calls to make at once
  --made-up        Use the made-up AI step. Needs no key and costs nothing
  --list           Print every case and its expected answers, and run nothing
  --rescore folder Grade the results saved in a folder again, against the test set as
                   it is now, and write report-rescored.md there. Makes no calls
  --out folder     Where to write the results. Leave out for test-set/results
`

// A way of making an AI step that hands back what each call used.
export type MakeInterpreter = (record: (call: Call) => void) => Interpreter

// What the app would use from what the AI step returned, by the same steps
// as the pages (see server/routes/describe/routes.ts).
export async function outcomeOf(interpreter: Interpreter, item: Case, today: string): Promise<Outcome> {
  const interpretation = checkedInterpretation(
    await interpreter.interpret({
      description: item.description,
      exchanges: item.exchanges ?? [],
      today,
    }),
  )
  const checked = checkedAnswers(interpretation.reading)
  const given = Object.entries(interpretation.reading)
    .filter(
      ([answer, value]) =>
        answer !== 'postcode' && value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0),
    )
    .map(([answer]) => answer)

  // The questions that apply depend on the answers, as on the pages.
  const answers: Answers = tidy({ route: 'describe', ...checked })
  const offered = interpretation.nextQuestion
  // Nothing is asked about text that was not understood, so a question
  // offered with it is not shown, as on the pages.
  const question = interpretation.understood ? usableQuestion(offered, answers) : undefined
  // Something still needs asking if a question about any answer would be
  // used. Nothing is asked about text that was not understood.
  const questionNeeded =
    interpretation.understood &&
    usableQuestion(
      { about: ['sectors', 'purposes', 'amounts', 'timeframe', 'matchFunding', 'equity'], question: 'Any' },
      answers,
    ) !== undefined
  const { postcode } = interpretation.reading

  return {
    understood: interpretation.understood,
    distress: interpretation.distress === true,
    ...(checked as Partial<Outcome>),
    ...(typeof postcode === 'string' && postcode.trim() !== '' && { postcode }),
    ...(question !== undefined && { question }),
    questionNeeded,
    ...(question === undefined &&
      offered !== undefined && { unusableQuestion: String(offered.question).slice(0, 300) }),
    failedChecks: given.filter(answer => !(answer in checked)),
  }
}

// Runs every case the given number of times, a few at once. A call that
// fails is recorded as a failure, not as a wrong answer.
export async function runCases(
  model: string,
  make: MakeInterpreter,
  testSet: TestSet,
  cases: Case[],
  repeats: number,
  concurrency: number,
  progress: () => void = () => {},
): Promise<Row[]> {
  const jobs = cases.flatMap(item => Array.from({ length: repeats }, (_, repeat) => ({ item, repeat })))
  const rows: Row[] = new Array(jobs.length)
  let next = 0

  async function worker(): Promise<void> {
    while (next < jobs.length) {
      const index = next
      next += 1
      const { item, repeat } = jobs[index]
      const row: Row = { model, id: item.id, kind: item.tags[0], repeat }

      try {
        row.outcome = await outcomeOf(
          make(call => {
            row.call = call
          }),
          item,
          testSet.today,
        )
        row.graded = grade(item.expected, row.outcome, item.questionMustNotContain)
      } catch (err) {
        row.error = (err as Error).message
      }
      rows[index] = row
      progress()
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
  return rows
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      set: { type: 'string' },
      model: { type: 'string' },
      repeat: { type: 'string', default: '1' },
      only: { type: 'string' },
      kind: { type: 'string' },
      concurrency: { type: 'string', default: '3' },
      'made-up': { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      rescore: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    console.log(HELP)
    return
  }

  const file = values.set ? fileFor(values.set) : DESCRIPTIONS_FILE
  const testSet = loadTestSet(file)
  if (values.list) {
    console.log(listing(testSet))
    return
  }

  if (values.rescore) {
    const saved = fs
      .readFileSync(path.join(values.rescore, 'results.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as Row)
    const rows = regrade(saved, testSet.cases)
    const models = [...new Set(rows.map(row => row.model))]
    const repeats = Math.max(...rows.map(row => row.repeat)) + 1
    const text = report(testSet, rows, {
      models,
      repeats,
      when: fs.statSync(path.join(values.rescore, 'results.jsonl')).mtime,
      source: path.basename(file),
    })

    fs.writeFileSync(path.join(values.rescore, 'report-rescored.md'), text)
    console.log(`\n${text.split('\n## Each kind of answer')[0].trim()}\n`)
    console.log(
      `Graded ${rows.length} saved results again. The report is in ${path.join(values.rescore, 'report-rescored.md')}`,
    )
    return
  }

  const only = values.only?.split(',').map(id => id.trim())
  const cases = testSet.cases.filter(
    item => (!only || only.includes(item.id)) && (!values.kind || item.tags[0] === values.kind),
  )
  const repeats = Math.max(1, Number(values.repeat) || 1)
  const concurrency = Math.max(1, Number(values.concurrency) || 1)

  if (cases.length === 0) throw new Error('No cases match --only or --kind')

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!values['made-up'] && !apiKey) {
    throw new Error('ANTHROPIC_API_KEY is not set. Set it, or use --made-up to try the script with the made-up AI step')
  }

  const models = values['made-up']
    ? ['made-up']
    : (values.model ?? DEFAULT_MODEL)
        .split(',')
        .map(model => model.trim())
        .filter(Boolean)
  const client = apiKey && !values['made-up'] ? anthropicClient(apiKey) : undefined

  console.log(
    `${cases.length} descriptions, ${repeats} time${repeats === 1 ? '' : 's'} each, for ${models.join(', ')}: ${cases.length * repeats * models.length} calls${values['made-up'] ? ', none of them paid' : ''}`,
  )

  const rows: Row[] = []

  for (const model of models) {
    const make: MakeInterpreter = values['made-up']
      ? () => new MadeUpInterpreter()
      : record => new AnthropicInterpreter({ apiKey: apiKey!, model, client, describeBadRequests: true, record })
    let done = 0

    rows.push(
      ...(await runCases(model, make, testSet, cases, repeats, concurrency, () => {
        done += 1
        process.stdout.write(`\r${model}: ${done} of ${cases.length * repeats}`)
      })),
    )
    process.stdout.write('\n')
  }

  const started = new Date()
  const folder = path.join(
    values.out ?? path.join(__dirname, 'results'),
    started.toISOString().replace(/[:.]/g, '-').slice(0, 19),
  )
  const text = report(testSet, rows, { models, repeats, when: started, source: path.basename(file) })

  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'results.jsonl'), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  fs.writeFileSync(path.join(folder, 'report.md'), text)

  console.log(`\n${text.split('\n## Each kind of answer')[0].trim()}\n`)
  console.log(`The full report and every result are in ${path.relative(process.cwd(), folder)}`)
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
