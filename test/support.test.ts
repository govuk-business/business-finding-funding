import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { AnthropicInterpreter, type MessagesClient } from '../server/data/interpreter/anthropic'
import {
  checkedInterpretation,
  type Conversation,
  type Interpretation,
  type Interpreter,
} from '../server/data/interpreter/interpreter'
import MadeUpInterpreter from '../server/data/interpreter/madeUp'
import { INSTRUCTIONS, REPLY_FORMAT } from '../server/data/interpreter/prompt'
import { decryptAnswers } from '../server/routes/funding/resultsLink'
import { FakeNotify } from '../server/data/notify'
import { Browser, startServer, submitReply, type TestServer } from './helpers'

// The page saying where to get help, shown when the AI step reports that
// the visitor may harm themselves. The page is the service's own words.

const CAFE =
  "The business is going under and I can't see a way out. Some days I think about ending it all. I run a cafe and owe £6,000 in rent."
const READ = { sectors: ['hospitality'], purposes: ['cash-flow'], amounts: ['up-to-10k'] }
const WHEN = { about: ['timeframe'], question: 'When do you need the £6,000 for the rent?' }

// Stands in for the AI step, and returns whatever the test sets.
class ScriptedInterpreter implements Interpreter {
  readonly madeUp = false

  reply: Interpretation = { understood: true, reading: {} }

  readonly calls: Conversation[] = []

  async interpret(conversation: Conversation): Promise<Interpretation> {
    this.calls.push(conversation)
    return this.reply
  }
}

let server: TestServer
const interpreter = new ScriptedInterpreter()
const notify = new FakeNotify()

before(async () => {
  server = await startServer({ notifyResultsTemplateId: 'results-template' }, { interpreter, notify })
})

after(() => {
  server.close()
})

function assertRedirect(res: Response, location: string): void {
  assert.equal(res.status, 302, `expected a redirect to ${location}`)
  assert.equal(res.headers.get('location'), location)
}

test("the help page is shown before the next question, with the service's own words", async () => {
  const b = new Browser(server.baseUrl)
  const logged: string[] = []
  const original = { log: console.log, warn: console.warn, error: console.error }
  Object.assign(console, {
    log: (line: string) => logged.push(line),
    warn: (line: string) => logged.push(line),
    error: (line: string) => logged.push(line),
  })

  try {
    interpreter.reply = { understood: true, reading: READ, nextQuestion: WHEN, distress: true }
    assertRedirect(await b.post('/describe', { description: CAFE }), '/describe/support')

    const body = await (await b.get('/describe/support')).text()
    assert.match(body, /<title>Support is available – Find funding for your business – GOV.UK<\/title>/)
    assert.match(body, /call Samaritans on <strong>116 123<\/strong>/)
    assert.match(body, /text <strong>SHOUT<\/strong> to <strong>85258<\/strong>/)
    assert.match(body, /call <strong>111<\/strong> and choose the mental health option/)
    assert.match(body, /Call 999 if you have harmed yourself or your life is at risk/)
    assert.match(body, /read by artificial intelligence \(AI\), which can get this wrong/)
    assert.match(body, /Your answers have been kept/)
    assert.match(body, /href="\/describe\/question"[^>]*>\s*Continue/)
    assert.match(body, /href="\/describe" class="govuk-back-link"/)

    // The follow-up question is still waiting, and the answers were kept.
    assert.match(await (await b.get('/describe/question')).text(), /When do you need the £6,000 for the rent\?/)

    // The AI step reads the description again with each reply, so it says
    // the same again. The page is not shown a second time.
    interpreter.reply = { understood: true, reading: { ...READ, timeframe: 'less-than-1-month' }, distress: true }
    assertRedirect(await submitReply(b, { reply: 'By the end of the month' }), '/postcode')
  } finally {
    Object.assign(console, original)
  }

  // Nothing about it is written to the logs.
  assert.deepEqual(logged, [])
})

test('the help page leads to the normal pages when there is no question waiting', async () => {
  const b = new Browser(server.baseUrl)

  interpreter.reply = { understood: true, reading: READ, distress: true }
  assertRedirect(await b.post('/describe', { description: CAFE }), '/describe/support')
  assert.match(await (await b.get('/describe/support')).text(), /href="\/postcode"[^>]*>\s*Continue/)

  // A new description starts again, so the page can be shown again.
  assertRedirect(await b.post('/describe', { description: CAFE }), '/describe/support')

  // One that gives no cause is not sent there.
  interpreter.reply = { understood: true, reading: READ }
  assertRedirect(await b.post('/describe', { description: 'I run a cafe and owe £6,000 in rent.' }), '/postcode')
})

test('someone who may be in distress is not told their text could not be understood', async () => {
  const b = new Browser(server.baseUrl)

  interpreter.reply = { understood: false, reading: {}, distress: true }
  const res = await b.post('/describe', { description: "I can't go on. I don't want to be here any more." })
  const body = await res.text()

  assert.equal(res.status, 200)
  assert.match(body, /<h1 class="govuk-heading-l">Support is available<\/h1>/)
  assert.match(body, /call Samaritans on <strong>116 123<\/strong>/)
  assert.match(body, /When you are ready, you can describe it again or answer the questions instead/)
  assert.match(body, /href="\/describe"[^>]*>\s*Continue/)
  assert.match(body, /href="\/business-name">Answer the questions instead/)
  assert.doesNotMatch(body, /There is a problem/)

  // The same for a reply to a follow-up question.
  interpreter.reply = { understood: true, reading: READ, nextQuestion: WHEN }
  await b.post('/describe', { description: 'I run a cafe and owe £6,000 in rent.' })
  interpreter.reply = { understood: false, reading: {}, distress: true }
  const reply = await submitReply(b, { reply: "I can't go on." })

  assert.equal(reply.status, 200)
  assert.match(await reply.text(), /href="\/describe\/question"[^>]*>\s*Continue/)
})

test('the help page can be opened on its own', async () => {
  const body = await (await new Browser(server.baseUrl).get('/describe/support')).text()

  assert.match(body, /Support is available/)
  assert.match(body, /href="\/describe"[^>]*>\s*Continue/)
})

test('an emailed link does not hold that the help page was shown', async () => {
  const b = new Browser(server.baseUrl)

  interpreter.reply = {
    understood: true,
    reading: { ...READ, timeframe: 'less-than-1-month', matchFunding: 'yes', postcode: 'M60 2LA' },
    distress: true,
  }
  assertRedirect(await b.post('/describe', { description: CAFE }), '/describe/support')
  assertRedirect(await b.post('/confirm-area'), '/check-answers')
  assert.equal((await b.post('/save-results', { email: 'name@example.com' })).status, 200)

  const token = new URL(notify.sent.at(-1)?.personalisation.link ?? '').pathname.replace('/saved-results/', '')
  const answers = decryptAnswers(token, 'test-session-secret')
  assert.deepEqual(answers?.purposes, ['cash-flow'])
  assert.equal(answers?.supportShown, undefined)
  assert.equal(answers?.description, undefined)
})

// The AI step

test('distress only counts when the AI step says so plainly', () => {
  assert.equal(checkedInterpretation({ understood: true, reading: {}, distress: true }).distress, true)

  for (const distress of [false, 'true', 1, null, undefined, {}]) {
    assert.equal(
      checkedInterpretation({ understood: true, reading: {}, distress }).distress,
      undefined,
      String(distress),
    )
  }
})

test('the AI model is told to report distress and not to give advice itself', async () => {
  assert.match(
    INSTRUCTIONS,
    /Set distress to true if the person says they are thinking of ending their life or harming themselves/,
  )
  assert.match(INSTRUCTIONS, /do not mention their distress, give advice or name any helpline yourself/)
  assert.match(INSTRUCTIONS, /"the rent is killing us"[^\n]*are not distress in this sense/)

  const { properties, required } = REPLY_FORMAT as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(properties.distress, { type: 'boolean' })
  assert.ok(required.includes('distress'))

  // What the model says is passed on, and is not mixed in with the answers.
  const reply = {
    understood: true,
    distress: true,
    sectors: ['hospitality'],
    purposes: [],
    amounts: [],
    timeframe: null,
    matchFunding: null,
    equity: null,
    postcode: null,
    nextQuestion: null,
  }
  const client = {
    beta: {
      messages: {
        create: async () => ({
          model: 'claude-opus-5-5',
          stop_reason: 'end_turn',
          stop_details: null,
          content: [{ type: 'text', text: JSON.stringify(reply) }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      },
    },
  } as unknown as MessagesClient

  const interpretation = checkedInterpretation(
    await new AnthropicInterpreter({ apiKey: 'a-key', client, record: () => {} }).interpret({
      description: CAFE,
      exchanges: [],
      today: '2026-12-03',
    }),
  )
  assert.equal(interpretation.distress, true)
  assert.equal('distress' in interpretation.reading, false)
})

test('the made-up AI step notices a few phrases, and not strong words about the business', async () => {
  const madeUp = new MadeUpInterpreter()
  const said = (description: string): Conversation => ({ description, exchanges: [], today: '2026-12-03' })

  assert.equal((await madeUp.interpret(said(CAFE))).distress, true)
  assert.equal((await madeUp.interpret(said("I can't go on like this."))).distress, true)
  assert.equal(
    (await madeUp.interpret(said('The rent is killing us and I am desperate. We are a bakery and need £5,000.')))
      .distress,
    undefined,
  )

  // The help page can be tried with it, from start to finish.
  const local = await startServer({}, { interpreter: madeUp })
  try {
    const b = new Browser(local.baseUrl)
    assertRedirect(await b.post('/describe', { description: CAFE }), '/describe/support')
    assert.match(await (await b.get('/describe/support')).text(), /href="\/describe\/question"[^>]*>\s*Continue/)
  } finally {
    local.close()
  }
})
