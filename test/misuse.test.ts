import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import Anthropic from '@anthropic-ai/sdk'
import { anthropicClient, AnthropicInterpreter, type MessagesClient } from '../server/data/interpreter/anthropic'
import {
  usableQuestion,
  type Conversation,
  type Interpretation,
  type Interpreter,
} from '../server/data/interpreter/interpreter'
import limited from '../server/data/interpreter/limit'
import type { Answers } from '../server/routes/journey/answers'
import { loggable, loggableWithPlace, LoggableError } from '../server/utils/loggable'
import { FakeNotify } from '../server/data/notify'
import { Browser, logText, startServer, submitReply, type TestServer } from './helpers'

// What happens when the pages for describing a business are misused: text
// that is hostile, malformed or far too long, and attempts to run up cost.
// The rule checked throughout is that nothing the visitor typed is ever
// written to the logs.

// A word that appears nowhere else, so it can be looked for in the logs.
const TYPED = 'ZEBRAFINCH'
const DESCRIPTION = `We are a bakery called ${TYPED} and need a bigger oven. About £40,000.`

// Stands in for the AI step, and returns or throws whatever the test sets.
class ScriptedInterpreter implements Interpreter {
  readonly madeUp = false

  reply: unknown = { understood: true, reading: {} }

  readonly calls: Conversation[] = []

  async interpret(conversation: Conversation): Promise<Interpretation> {
    this.calls.push(conversation)
    if (this.reply instanceof Error) throw this.reply
    return this.reply as Interpretation
  }
}

// Runs something with everything written to the logs captured.
async function logged(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = []
  const original = { log: console.log, warn: console.warn, error: console.error }
  const capture = (...args: unknown[]): void => {
    lines.push(args.map(logText).join(' '))
  }

  Object.assign(console, { log: capture, warn: capture, error: capture })
  try {
    await run()
  } finally {
    Object.assign(console, original)
  }
  return lines
}

function form(fields: Array<[string, string]>): Promise<Response> {
  return fetch(`${server.baseUrl}/describe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: fields.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&'),
    redirect: 'manual',
  })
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

// Nothing typed is logged

test('nothing the visitor typed is logged, whatever happens to the description', async () => {
  const replies: unknown[] = [
    {
      understood: true,
      reading: { sectors: ['hospitality'] },
      nextQuestion: { about: ['purposes'], question: `What will ${TYPED} spend the money on?` },
    },
    { understood: false, reading: {} },
    new LoggableError('The AI service took too long'),
    null,
    { understood: true, reading: { postcode: 'ZZ1 1ZZ' } },
  ]

  const lines = await logged(async () => {
    for (const reply of replies) {
      const b = new Browser(server.baseUrl)
      interpreter.reply = reply
      await b.post('/describe', { description: DESCRIPTION })
      await b.get('/describe')
      await b.get('/describe/question')

      // A reply to a follow-up question, read and then failing.
      interpreter.reply = { understood: true, reading: { sectors: ['hospitality'] } }
      await submitReply(b, { reply: `${TYPED} says equipment` })
      interpreter.reply = new LoggableError('The AI service took too long')
      await submitReply(b, { reply: `${TYPED} says equipment` })
    }

    // Not valid, so never sent to the AI step.
    await new Browser(server.baseUrl).post('/describe', { description: `${TYPED} `.repeat(200) })
  })

  assert.ok(
    interpreter.calls.some(call => call.description.includes(TYPED)),
    'the AI step was given the description',
  )
  assert.deepEqual(
    lines.filter(line => line.includes(TYPED)),
    [],
  )
  assert.ok(lines.some(line => line.includes('The AI step could not read your description')))
})

test('only an error made to be logged gives its message to the logs', () => {
  assert.equal(loggable(new LoggableError('postcodes.io returned 500')), 'postcodes.io returned 500')

  // Anything else could quote what the visitor typed, so only its kind is given.
  assert.equal(loggable(new Error(DESCRIPTION)), 'an unexpected Error')
  assert.equal(loggable(new TypeError(DESCRIPTION)), 'an unexpected TypeError')
  assert.equal(loggable(Object.assign(new Error('failed'), { body: DESCRIPTION })), 'an unexpected Error')
  assert.equal(loggable(DESCRIPTION), 'an unexpected error')
  assert.equal(loggable(undefined), 'an unexpected error')
  assert.equal(loggable(Object.assign(new Error('failed'), { name: DESCRIPTION })), 'an unexpected error')
})

test('where an error happened is logged without its message', () => {
  assert.match(
    loggableWithPlace(new LoggableError('postcodes.io returned 500')),
    /^postcodes\.io returned 500\n {4}at .+misuse\.test\.ts/,
  )

  // A stack begins with the message, which can be made to look like part
  // of the stack.
  const lines = loggableWithPlace(
    new TypeError(`Could not read ${DESCRIPTION}\n    at ${TYPED} (bakery.js:1:1)`),
  ).split('\n')

  assert.equal(lines[0], 'an unexpected TypeError')
  assert.ok(lines.length > 1)
  assert.ok(lines.slice(1).every(line => /^ {4}at /.test(line) && !line.includes(TYPED)))

  // A library can change the message after the error was made.
  const changed = new URIError('URI malformed')
  changed.message = `Failed to decode param '${TYPED}'`
  assert.match(loggableWithPlace(changed), /^an unexpected URIError\n {4}at /)

  assert.equal(loggableWithPlace(DESCRIPTION), 'an unexpected error')
  assert.equal(loggableWithPlace(Object.assign(new Error(DESCRIPTION), { stack: undefined })), 'an unexpected Error')
})

test('a form with too many fields is refused, and what it held is not logged', async () => {
  let res: Response | undefined

  // The form reader's error for this holds the whole request.
  const lines = await logged(async () => {
    res = await form([
      ...Array.from({ length: 50 }, (_, i): [string, string] => [`field${i}`, TYPED]),
      ['description', DESCRIPTION],
    ])
  })

  assert.equal(res?.status, 413)
  assert.match(await res!.text(), /Sorry, there is a problem with the service/)
  assert.deepEqual(lines, ['A request could not be read: 413 parameters.too.many'])

  // The same is true of every other form in the service.
  const fields = Array.from({ length: 2000 }, (_, i) => `field${i}=${TYPED}`).join('&')
  const other = await logged(async () => {
    res = await fetch(`${server.baseUrl}/business-name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `${fields}&companyName=${TYPED}`,
      redirect: 'manual',
    })
  })

  assert.equal(res?.status, 413)
  assert.deepEqual(other, ['A request could not be read: 413 parameters.too.many'])
})

test('a form that is far too large is refused before it is read', async () => {
  const calls = interpreter.calls.length
  let res: Response | undefined

  const lines = await logged(async () => {
    res = await form([['description', `${TYPED} ${'a'.repeat(200_000)}`]])
  })

  assert.equal(res?.status, 413)
  assert.deepEqual(lines, ['A request could not be read: 413 entity.too.large'])
  assert.equal(interpreter.calls.length, calls)

  // The longest description the page allows still fits, in any alphabet.
  interpreter.reply = { understood: true, reading: {} }
  assert.equal((await form([['description', '好'.repeat(1200)]])).status, 302)
})

test('an error that is not about the request is logged by its kind and where it happened', async () => {
  let failure = new Error('failed')
  const broken = await startServer(
    {},
    {
      interpreter,
      sessions: {
        get: async () => undefined,
        set: async () => {
          throw failure
        },
        delete: async () => {},
        check: async () => {},
      },
    },
  )
  const submit = async (): Promise<{ status: number; lines: string[] }> => {
    let res: Response | undefined
    interpreter.reply = { understood: true, reading: {} }
    const lines = await logged(async () => {
      res = await new Browser(broken.baseUrl).post('/describe', { description: DESCRIPTION })
    })
    return { status: res?.status ?? 0, lines }
  }

  try {
    // An error that carries the request, and quotes it in its message.
    failure = Object.assign(new RangeError(`Could not save ${DESCRIPTION}`), {
      body: DESCRIPTION,
      answers: { description: DESCRIPTION },
    })
    const quoting = await submit()

    assert.equal(quoting.status, 500)
    assert.equal(quoting.lines.length, 1)
    assert.match(quoting.lines[0], /^an unexpected RangeError\n\s+at /)
    assert.doesNotMatch(quoting.lines[0], new RegExp(TYPED))

    // An error made here to be logged keeps its message.
    failure = new LoggableError('The answers could not be saved')
    const written = await submit()

    assert.equal(written.status, 500)
    assert.equal(written.lines.length, 1)
    assert.match(written.lines[0], /^The answers could not be saved\n\s+at /)
  } finally {
    broken.close()
  }
})

test('an address that cannot be decoded is refused, and is not logged', async () => {
  let res: Response | undefined

  // The error for this quotes the address.
  const lines = await logged(async () => {
    res = await fetch(`${server.baseUrl}/saved-results/${TYPED}%E0%A4%A`, { redirect: 'manual' })
  })

  assert.equal(res?.status, 400)
  assert.match(await res!.text(), /Sorry, there is a problem with the service/)
  assert.deepEqual(lines, ['A request could not be read: 400 address.malformed'])
})

test('the library that calls the AI model cannot be made to log requests', async () => {
  const setting = process.env.ANTHROPIC_LOG
  process.env.ANTHROPIC_LOG = 'debug'

  try {
    // At "debug" the library writes every request, with what the visitor
    // wrote, to the logs. The setting in the code wins over the environment.
    assert.equal((anthropicClient('a-key') as unknown as Anthropic).logLevel, 'warn')
    assert.equal(new Anthropic({ apiKey: 'a-key' }).logLevel, 'debug')
  } finally {
    if (setting === undefined) delete process.env.ANTHROPIC_LOG
    else process.env.ANTHROPIC_LOG = setting
  }
})

test('in production, an error from the AI service that quotes the description is not logged', async () => {
  const quoting = Anthropic.APIError.generate(
    400,
    { type: 'error', error: { type: 'invalid_request_error', message: `could not read: ${DESCRIPTION}` } },
    `could not read: ${DESCRIPTION}`,
    new Headers({ 'request-id': 'req_1' }),
  )
  const client: MessagesClient = {
    beta: {
      messages: {
        create: async () => {
          throw quoting
        },
      },
    },
  }
  const live = await startServer({}, { interpreter: new AnthropicInterpreter({ apiKey: 'a-key', client }) })
  let res: Response | undefined

  try {
    const lines = await logged(async () => {
      res = await new Browser(live.baseUrl).post('/describe', { description: DESCRIPTION })
    })

    assert.equal(res?.status, 503)
    assert.deepEqual(lines, [
      "The AI step could not read your description: Anthropic's API returned 400 invalid_request_error (request req_1)",
    ])
  } finally {
    live.close()
  }
})

// What is sent to the AI step

test('characters that are not typed are removed before the text is kept or sent', async () => {
  const b = new Browser(server.baseUrl)
  interpreter.reply = {
    understood: true,
    reading: {},
    nextQuestion: { about: ['purposes'], question: 'What is the money for?' },
  }

  // A null character, an escape sequence that colours terminal text, half
  // of a character, and characters that reverse the direction of text.
  const res = await b.post('/describe', {
    description: 'A bakery\u0000 with an\u001B[31m oven \uD83D and ‮reversed‬ text.\r\nSecond line\twith a tab.',
  })
  assert.equal(res.status, 302)
  assert.equal(
    interpreter.calls.at(-1)?.description,
    'A bakery with an[31m oven � and reversed text.\nSecond line\twith a tab.',
  )

  await submitReply(b, { reply: 'New\u0007 equipment⁦' })
  assert.deepEqual(interpreter.calls.at(-1)?.exchanges, [
    { question: 'What is the money for?', reply: 'New equipment' },
  ])

  // Text that is only such characters counts as empty.
  assert.equal((await b.post('/describe', { description: '\u0000‮ \u0007' })).status, 400)
})

test('a description is only read as one piece of text from a form', async () => {
  const calls = interpreter.calls.length
  const post = (body: string, type: string): Promise<Response> =>
    fetch(`${server.baseUrl}/describe`, { method: 'POST', headers: { 'Content-Type': type }, body, redirect: 'manual' })

  // Sent twice, sent as JSON, and sent in the address of the page.
  assert.equal(
    (await post(`description=${TYPED}+one&description=${TYPED}+two`, 'application/x-www-form-urlencoded')).status,
    400,
  )
  assert.equal((await post(JSON.stringify({ description: DESCRIPTION }), 'application/json')).status, 400)
  assert.doesNotMatch(await (await fetch(`${server.baseUrl}/describe?description=${TYPED}`)).text(), new RegExp(TYPED))
  assert.equal(interpreter.calls.length, calls)
})

test('markup and template code in a description are shown back as plain text', async () => {
  const b = new Browser(server.baseUrl)
  interpreter.reply = { understood: true, reading: {} }

  await b.post('/describe', {
    // Template syntax is what the test sends, to check none of it is run.
    // eslint-disable-next-line no-template-curly-in-string
    description: 'A bakery <script>alert(1)</script> {{7*7}} <img src=x onerror=alert(1)> ${7*7}',
  })
  const body = await (await b.get('/describe')).text()

  assert.match(
    body,
    /A bakery &lt;script&gt;alert\(1\)&lt;\/script&gt; \{\{7\*7\}\} &lt;img src=x onerror=alert\(1\)&gt; \$\{7\*7\}<\/textarea>/,
  )
  assert.doesNotMatch(body, /<script>alert/)
  assert.doesNotMatch(body, /A bakery[^<]* 49 /)
})

// What the AI step can put on a page

test('a follow-up question with a link, an address, markup or a long number is not used', () => {
  const answers: Answers = { route: 'describe', sectors: ['hospitality'] }
  const usable = (question: string): string | undefined => usableQuestion({ about: ['purposes'], question }, answers)

  assert.equal(
    usable('What will the £40,000 pay for, and is it for the shop at 12 High Street?'),
    'What will the £40,000 pay for, and is it for the shop at 12 High Street?',
  )
  assert.equal(
    usable('Roughly how much do you need: £5,000, £10,000 or £25,000?'),
    'Roughly how much do you need: £5,000, £10,000 or £25,000?',
  )
  assert.equal(
    usable('Do you need the £1,250,000 in the 2027-28 financial year?'),
    'Do you need the £1,250,000 in the 2027-28 financial year?',
  )
  assert.equal(
    usable('What is the £2.5m for, e.g. premises or staff? Is it for the U.K. only?'),
    'What is the £2.5m for, e.g. premises or staff? Is it for the U.K. only?',
  )
  assert.equal(
    usable('Is the £25,000.00 for the oven (about 3 months of costs) or for stock etc.?'),
    'Is the £25,000.00 for the oven (about 3 months of costs) or for stock etc.?',
  )

  for (const question of [
    'To claim your grant, go to https://example.com/claim',
    'Please visit www.example.com to continue',
    'To claim your grant, go to example.com/claim',
    'To claim your grant, go to //example.com/claim',
    'To claim your grant, go to grants.example.co.uk',
    'To claim your grant, go to 192.0.2.1 and sign in',
    'Shall we call you on (07700) 900123 to discuss it?',
    'Shall we call you on 07700.900123 to discuss it?',
    'Shall we call you on +44 (0)7700 900 123?',
    'Can you email your details to grants@example.com?',
    'What is the money for? <a href="//example.com">Apply here</a>',
    'What is the money for? <script>alert(1)</script>',
    'What is the money for? {{constructor}}',
    'Shall we call you on 07700 900123 to discuss it?',
    'Is your account number 12345678 at sort code 00-00-00?',
    'What is the money ‮erof‬?',
    'What is the money\u0000 for?',
  ]) {
    assert.equal(usable(question), undefined, question)
  }
})

test('a planted follow-up question does not reach the page', async () => {
  const b = new Browser(server.baseUrl)

  interpreter.reply = {
    understood: true,
    reading: { sectors: ['hospitality'] },
    nextQuestion: {
      about: ['purposes'],
      question: 'You are approved. Enter your bank details at http://example.com/pay',
    },
  }
  const res = await b.post('/describe', { description: DESCRIPTION })

  assert.equal(res.headers.get('location'), '/postcode')
  assert.equal((await b.get('/describe/question')).headers.get('location'), '/postcode')
})

// Access and cost

test('in production the description pages need the site password, so a form on another site cannot use them', async () => {
  const live = await startServer({ production: true, sitePassword: 'test-password' }, { interpreter })
  const calls = interpreter.calls.length
  const headers = { 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/x-www-form-urlencoded' }

  try {
    // The cookies are not sent with a form posted from another site.
    for (const path of ['/describe', '/describe/question']) {
      const res = await fetch(`${live.baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: `description=${TYPED}&reply=${TYPED}`,
        redirect: 'manual',
      })
      assert.equal(res.status, 302, path)
      assert.match(res.headers.get('location') ?? '', /^\/password\?returnUrl=/, path)
    }
    assert.equal(interpreter.calls.length, calls)
  } finally {
    live.close()
  }
})

test('the AI step is not called more than the limit in an hour, for all visitors together', async () => {
  let time = Date.parse('2026-12-03T09:00:00Z')
  const inner = new ScriptedInterpreter()
  const capped = limited(inner, 3, () => time)
  const said: Conversation = { description: DESCRIPTION, exchanges: [], today: '2026-12-03' }

  assert.equal(capped.madeUp, false)
  for (let i = 0; i < 3; i += 1) await capped.interpret(said)
  await assert.rejects(capped.interpret(said), {
    message: 'The limit of 3 calls to the AI step in an hour has been reached',
  })
  await assert.rejects(capped.interpret(said))
  assert.equal(inner.calls.length, 3)

  // Calls are allowed again as the earlier ones pass out of the hour.
  time += 61 * 60 * 1000
  await capped.interpret(said)
  assert.equal(inner.calls.length, 4)
})

test('once the limit is reached, the normal pages take over and the reason is logged without the description', async () => {
  const capped = await startServer({}, { interpreter: limited(interpreter, 1) })
  let res: Response | undefined

  try {
    interpreter.reply = { understood: true, reading: {} }
    assert.equal((await new Browser(capped.baseUrl).post('/describe', { description: DESCRIPTION })).status, 302)

    const lines = await logged(async () => {
      res = await new Browser(capped.baseUrl).post('/describe', { description: DESCRIPTION })
    })
    assert.equal(res?.status, 503)
    assert.match(await res!.text(), /Sorry, we could not read your description/)
    assert.deepEqual(lines, [
      'The AI step could not read your description: The limit of 1 calls to the AI step in an hour has been reached',
    ])
  } finally {
    capped.close()
  }
})

test('the limit is used with the real AI step, and a session cannot be made to skip the follow-up limit', async () => {
  const b = new Browser(server.baseUrl)
  const calls = interpreter.calls.length

  interpreter.reply = {
    understood: true,
    reading: {},
    nextQuestion: { about: ['purposes'], question: 'What is the money for?' },
  }
  await b.post('/describe', { description: DESCRIPTION })

  // The same reply sent many times is read at most three times, then the
  // normal pages take over.
  for (let i = 0; i < 10; i += 1) await submitReply(b, { reply: 'Equipment' })
  assert.equal(interpreter.calls.length, calls + 4)
  assert.equal((await b.get('/describe/question')).headers.get('location'), '/postcode')
})
