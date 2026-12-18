import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  checkedAnswers,
  checkedInterpretation,
  usableQuestion,
  type Conversation,
  type Interpretation,
  type Interpreter,
  type NextQuestion,
  type Reading,
} from '../server/data/interpreter/interpreter'
import MadeUpInterpreter from '../server/data/interpreter/madeUp'
import { decryptAnswers } from '../server/routes/funding/resultsLink'
import type { Answers } from '../server/routes/journey/answers'
import { canVisit, nextPath, previousPath, tidy } from '../server/routes/journey/steps'
import { LoggableError } from '../server/utils/loggable'
import { FakeNotify } from '../server/data/notify'
import type { Area } from '../server/data/postcodes'
import { Browser, startServer, submitReply, type TestServer } from './helpers'

const MANCHESTER: Area = {
  postcode: 'M60 2LA',
  localAuthority: 'Manchester',
  localAuthorityCode: 'E08000003',
  region: 'North West',
  country: 'England',
}

const BAKERY =
  'We are a bakery. We want a bigger oven and two apprentices. It will cost about £40,000 and we can put in some of our own money.'

const EVERYTHING: Reading = {
  sectors: ['hospitality', 'manufacturing'],
  purposes: ['equipment', 'hire-staff'],
  amounts: ['25k-to-50k'],
  timeframe: '4-to-6-months',
  matchFunding: 'yes',
  postcode: 'm602la',
}

// Stands in for the AI step, and returns whatever the test sets.
class ScriptedInterpreter implements Interpreter {
  readonly madeUp = false

  reply: Interpretation | Error = { understood: true, reading: {} }

  readonly calls: Conversation[] = []

  async interpret(conversation: Conversation): Promise<Interpretation> {
    this.calls.push(conversation)
    if (this.reply instanceof Error) throw this.reply
    return this.reply
  }

  // Sets what is read next, and the follow-up question to ask, if any.
  reads(reading: Reading, nextQuestion?: NextQuestion): void {
    this.reply = { understood: true, reading, ...(nextQuestion && { nextQuestion }) }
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

function browser(): Browser {
  return new Browser(server.baseUrl)
}

function assertRedirect(res: Response, location: string): void {
  assert.equal(res.status, 302, `expected a redirect to ${location}`)
  assert.equal(res.headers.get('location'), location)
}

// Describes a business that gives every answer, and confirms the area.
async function describeEverything(b: Browser): Promise<void> {
  interpreter.reads(EVERYTHING)
  assertRedirect(await b.post('/describe', { description: BAKERY }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/check-answers')
}

// The steps

test('the Companies House questions are not asked on the description route', () => {
  const described: Answers = { route: 'describe', description: BAKERY }

  assert.equal(nextPath(described), '/postcode')
  assert.equal(canVisit('/business-name', described), false)
  assert.equal(canVisit('/registered-address', described), false)
  assert.equal(previousPath('/postcode', described), '/describe')
  assert.equal(previousPath('/postcode', {}), '/confirm-business')
  assert.equal(previousPath('/business-name', {}), '/')

  const complete: Answers = {
    ...described,
    area: MANCHESTER,
    areaConfirmed: true,
    sectors: ['hospitality'],
    purposes: ['equipment'],
    amounts: ['25k-to-50k'],
    timeframe: '4-to-6-months',
    matchFunding: 'yes',
  }
  assert.equal(nextPath(complete), '/check-answers')
  assert.deepEqual(tidy(complete), complete)
})

test('company answers are removed on the description route', () => {
  const company = {
    number: '00000001',
    name: 'EXAMPLE BAKERY LIMITED',
    status: 'active',
    addressLines: [],
    postcode: 'M60 2LA',
    sicCodes: [],
  }

  assert.deepEqual(
    tidy({
      route: 'describe',
      description: BAKERY,
      companySearch: 'example',
      company,
      companyConfirmed: true,
      useRegisteredAddress: true,
      area: MANCHESTER,
    }),
    { route: 'describe', description: BAKERY, area: MANCHESTER },
  )
})

// Checking what the AI step returns

test('answers from the AI step go through the same checks as the question pages', () => {
  assert.deepEqual(checkedAnswers(EVERYTHING), {
    sectors: ['hospitality', 'manufacturing'],
    purposes: ['equipment', 'hire-staff'],
    amounts: ['25k-to-50k'],
    timeframe: '4-to-6-months',
    matchFunding: 'yes',
  })

  // Not in the list, too many, an option that cannot be combined, more than
  // one where one is allowed, and values of the wrong type.
  assert.deepEqual(checkedAnswers({ sectors: ['hospitality', 'made-up'] }), {})
  assert.deepEqual(checkedAnswers({ sectors: ['manufacturing', 'construction', 'technology', 'education'] }), {})
  assert.deepEqual(checkedAnswers({ amounts: ['up-to-10k', 'not-sure'] }), {})
  assert.deepEqual(checkedAnswers({ timeframe: ['1-to-3-months', '4-to-6-months'] as unknown as string }), {})
  assert.deepEqual(checkedAnswers({ matchFunding: 'maybe', equity: true as unknown as string }), {})
  assert.deepEqual(checkedAnswers({ purposes: ['equipment', 5 as unknown as string] }), {})
  assert.deepEqual(checkedAnswers({ sectors: [], purposes: null as unknown as string[] }), {})

  // Repeats are removed, and answers the AI step cannot give are ignored.
  assert.deepEqual(checkedAnswers({ purposes: ['equipment', 'equipment'] }), { purposes: ['equipment'] })
  assert.deepEqual(checkedAnswers({ premisesInArea: 'yes', shortlist: ['a-scheme'] } as Reading), {})

  // Not a reading at all.
  for (const reading of [null, undefined, 'sectors', 5, []]) {
    assert.deepEqual(checkedAnswers(reading as unknown as Reading), {})
  }
})

test('what the AI step returns is checked before any of it is used', () => {
  assert.deepEqual(
    checkedInterpretation({
      understood: true,
      reading: { sectors: ['technology'] },
      nextQuestion: SPEND,
      other: 'ignored',
    }),
    {
      understood: true,
      reading: { sectors: ['technology'] },
      nextQuestion: SPEND,
    },
  )

  // A reading or a question that is missing or in the wrong form is left out.
  assert.deepEqual(checkedInterpretation({ understood: true, reading: null, nextQuestion: null }), {
    understood: true,
    reading: {},
  })
  assert.deepEqual(checkedInterpretation({ understood: false, reading: 'none', nextQuestion: 'How much?' }), {
    understood: false,
    reading: {},
  })

  for (const value of [null, undefined, 'understood', [], {}, { reading: {} }, { understood: 'yes', reading: {} }]) {
    assert.throws(() => checkedInterpretation(value), /The AI step did not return a reading/)
  }
})

test('the made-up AI step picks out key words and figures', async () => {
  const madeUp = new MadeUpInterpreter()

  const said = (description: string, exchanges: Conversation['exchanges'] = []): Conversation => ({
    description,
    exchanges,
    today: '2026-12-02',
  })

  assert.deepEqual(await madeUp.interpret(said(`${BAKERY} We are at M60 2LA and do not want any investors.`)), {
    understood: true,
    reading: {
      sectors: ['hospitality'],
      purposes: ['hire-staff', 'equipment'],
      amounts: ['25k-to-50k'],
      matchFunding: 'yes',
      equity: 'no',
      postcode: 'm60 2la',
    },
    nextQuestion: { about: ['timeframe'], question: 'In how many months do you need the funding?' },
  })
  assert.deepEqual((await madeUp.interpret(said('We need £8k and then about £1.5 million'))).reading.amounts, [
    'up-to-10k',
    'over-250k',
  ])
  assert.equal((await madeUp.interpret(said('What is the weather like today?'))).understood, false)
})

test('the made-up AI step asks set questions, reads the replies and does not ask twice', async () => {
  const madeUp = new MadeUpInterpreter()
  const description = 'I run a small software company and need money to grow'
  const exchanges: Conversation['exchanges'] = []
  const asked: string[] = []

  for (const reply of ['Taking on staff', 'About 30 grand', 'by April', 'No', 'Not sure']) {
    const { nextQuestion } = await madeUp.interpret({ description, exchanges, today: '2026-12-02' })
    asked.push(nextQuestion?.about[0] ?? 'nothing')
    exchanges.push({ question: nextQuestion?.question ?? '', reply })
  }

  // The timing was not understood, but is not asked again.
  assert.deepEqual(asked, ['purposes', 'amounts', 'timeframe', 'matchFunding', 'equity'])
  assert.deepEqual(await madeUp.interpret({ description, exchanges, today: '2026-12-02' }), {
    understood: true,
    reading: {
      sectors: ['technology'],
      purposes: ['hire-staff'],
      amounts: ['25k-to-50k'],
      matchFunding: 'no',
      equity: 'not-sure',
    },
  })
})

// The pages

test('the description route is not offered without the AI step', async () => {
  const without = await startServer()

  try {
    assert.doesNotMatch(await (await fetch(`${without.baseUrl}/`)).text(), /describe/i)
    assert.equal((await fetch(`${without.baseUrl}/describe`)).status, 404)
  } finally {
    without.close()
  }
})

test('the start page offers the description route', async () => {
  const b = browser()

  assert.match(
    await (await b.get('/')).text(),
    /href="\/start\/describe">describe your business in your own words<\/a>/,
  )

  const body = await (await b.get('/describe')).text()
  assert.match(
    body,
    /<title>Tell us about your business and what you need funding for – Find funding for your business – GOV.UK<\/title>/,
  )
  assert.match(body, /We use artificial intelligence \(AI\) to read what you write/)
  assert.match(body, /Do not include personal information/)
  assert.match(
    body,
    /<textarea[^>]*name="description"[^>]*autocomplete="off"/,
    'the browser does not put an earlier description back on Back',
  )
  assert.match(body, /href="\/" class="govuk-back-link"/)
  assert.match(body, /href="\/business-name">answer the questions instead/)
  assert.doesNotMatch(body, /made-up AI step/)
})

test('a description is needed, and cannot be too long', async () => {
  const b = browser()
  const calls = interpreter.calls.length

  for (const [description, error] of [
    ['  ', 'Enter a description of your business and what you need funding for'],
    ['a'.repeat(1201), 'Description must be 1,200 characters or fewer'],
  ]) {
    const res = await b.post('/describe', { description })
    assert.equal(res.status, 400)
    const body = await res.text()
    assert.match(body, /<title>Error: Tell us about your business/)
    assert.match(body, new RegExp(`href="#description">${error}`))
  }
  assert.equal(interpreter.calls.length, calls)

  // A line break is sent as two characters but counts as one.
  interpreter.reads({})
  assertRedirect(await b.post('/describe', { description: `${'a'.repeat(1198)}\r\nb` }), '/postcode')
})

test('the answers are filled in from the description', async () => {
  const b = browser()
  await describeEverything(b)

  const call = interpreter.calls.at(-1)
  assert.equal(call?.description, BAKERY)
  assert.deepEqual(call?.exchanges, [])
  assert.match(call?.today ?? '', /^\d{4}-\d{2}-\d{2}$/)

  let body = await (await b.get('/confirm-area')).text()
  assert.match(body, /M60 2LA is in Manchester/)

  body = await (await b.get('/check-answers')).text()
  assert.match(body, /We filled in these answers from your description/)
  assert.match(body, /href="\/describe">Change your description/)
  assert.match(body, /Manchester \(M60 2LA\)/)
  assert.match(body, /Hospitality, Accommodation and Food Service Activities<br>Manufacturing/)
  assert.match(body, /Invest in equipment<br>Hire staff/)
  assert.match(body, /£25,001 to £50,000/)
  assert.match(body, /In 4 to 6 months/)
  assert.doesNotMatch(body, />\s*Company\s*</)
  assert.match(body, /href="\/postcode">Change<span class="govuk-visually-hidden"> funding area/)

  const results = await b.get('/results')
  assert.equal(results.status, 200)
  body = await results.text()
  assert.match(body, /These are based on your answers\./)
  assert.match(body, /Example North West Business Loan/)

  // The description is shown again if they go back to change it.
  assert.match(await (await b.get('/describe')).text(), /We are a bakery\. We want a bigger oven/)
})

test('the normal pages ask for anything the description left out', async () => {
  const b = browser()

  interpreter.reads({ sectors: ['technology'] })
  assertRedirect(
    await b.post('/describe', { description: 'I run a small software company and need money to grow' }),
    '/postcode',
  )
  assert.match(await (await b.get('/postcode')).text(), /href="\/describe" class="govuk-back-link"/)

  assertRedirect(await b.post('/postcode', { postcode: 'LS1 1UR' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/purpose')
  assert.match(await (await b.get('/sector')).text(), /value="technology" checked/)

  assertRedirect(await b.post('/purpose', { purposes: 'hire-staff' }), '/amount')
  assertRedirect(await b.post('/amount', { amounts: 'not-sure' }), '/timeframe')
  assertRedirect(await b.post('/timeframe', { timeframe: 'no-fixed-date' }), '/match-funding')
  assertRedirect(await b.post('/match-funding', { matchFunding: 'no' }), '/equity')
  assertRedirect(await b.post('/equity', { equity: 'not-sure' }), '/check-answers')
  assert.equal((await b.get('/results')).status, 200)
})

test('an answer that fails the checks is asked on its normal page', async () => {
  const b = browser()

  // Being open to investors is only asked when the business cannot cover
  // part of the costs, so that answer is dropped too.
  interpreter.reads({ ...EVERYTHING, sectors: ['hospitality', 'made-up'], equity: 'yes' })
  assertRedirect(await b.post('/describe', { description: BAKERY }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/sector')
  assertRedirect(await b.post('/sector', { sectors: 'hospitality' }), '/check-answers')
  assert.doesNotMatch(await (await b.get('/check-answers')).text(), /Open to investors/)
})

test('a postcode that cannot be found is asked for on the postcode page', async () => {
  const b = browser()

  interpreter.reads({ ...EVERYTHING, postcode: 'ZZ1 1ZZ' })
  assertRedirect(await b.post('/describe', { description: BAKERY }), '/postcode')
})

test('a description that is not about a business is not used', async () => {
  const b = browser()
  await describeEverything(b)

  interpreter.reply = { understood: false, reading: { sectors: ['technology'] } }
  const res = await b.post('/describe', { description: 'What is the weather like today? <script>alert(1)</script>' })
  assert.equal(res.status, 400)
  const body = await res.text()
  assert.match(body, /href="#description">We could not work out what your business needs\. Add more detail/)
  assert.match(body, />What is the weather like today\? &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/textarea>/)

  // The answers from the earlier description are kept.
  assert.match(await (await b.get('/check-answers')).text(), /Manufacturing/)
})

test('the normal pages take over if the AI step fails, and the description is not logged', async () => {
  const b = browser()
  const logged: string[] = []
  const { error } = console
  console.error = (...args: unknown[]) => {
    logged.push(args.join(' '))
  }

  try {
    interpreter.reply = new LoggableError('The AI service took too long')
    const res = await b.post('/describe', { description: BAKERY })
    assert.equal(res.status, 503)
    const body = await res.text()
    assert.match(body, /<h1 class="govuk-heading-l">Sorry, we could not read your description<\/h1>/)
    assert.match(body, /href="\/postcode"[^>]*>\s*Continue/)
    assert.match(body, /href="\/describe">Change your description and try again/)
  } finally {
    console.error = error
  }

  assert.deepEqual(logged, ['The AI step could not read your description: The AI service took too long'])

  assertRedirect(await b.post('/postcode', { postcode: 'M60 2LA' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/sector')
})

test('entering a company name after Start now leaves the description route', async () => {
  const b = browser()
  await describeEverything(b)

  // Looking at the first question changes nothing.
  const res = await b.get('/business-name')
  assert.equal(res.status, 200)
  assert.match(await res.text(), /What is your company called\?/)
  assert.equal((await b.get('/check-answers')).status, 200)
  assert.match(await (await b.get('/describe')).text(), /We are a bakery/)

  // A company name that is not valid changes nothing either.
  assert.equal((await b.post('/business-name', { companyName: '' })).status, 400)
  assert.equal((await b.get('/check-answers')).status, 200)

  assertRedirect(await b.post('/business-name', { companyName: 'example' }), '/select-business')
  assertRedirect(await b.get('/check-answers'), '/select-business')
  assert.doesNotMatch(await (await b.get('/describe')).text(), /We are a bakery/)

  assertRedirect(await b.post('/select-business', { companyNumber: '00000001' }), '/confirm-business')
  assertRedirect(await b.post('/confirm-business'), '/registered-address')
  assertRedirect(await b.post('/registered-address', { useRegisteredAddress: 'yes' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/sector')
})

test('an emailed link does not hold the description', async () => {
  const b = browser()
  await describeEverything(b)

  assert.match(await (await b.get('/save-results')).text(), /funding results and shortlist\.<\/p>/)
  assert.equal((await b.post('/save-results', { email: 'name@example.com' })).status, 200)

  const email = notify.sent.at(-1)
  assert.equal(email?.personalisation.business_name, 'your business')

  const token = new URL(email?.personalisation.link ?? '').pathname.replace('/saved-results/', '')
  const answers = decryptAnswers(token, 'test-session-secret')
  assert.equal(answers?.route, 'describe')
  assert.equal(answers?.description, undefined)
  assert.deepEqual(answers?.sectors, ['hospitality', 'manufacturing'])

  const other = browser()
  assertRedirect(await other.get(`/saved-results/${token}`), '/results')
  assert.equal((await other.get('/results')).status, 200)

  const body = await (await other.get('/check-answers')).text()
  assert.match(body, /We filled in these answers from your description/)
  assert.doesNotMatch(body, /Change your description/)
})

test('the normal pages take over if the AI step returns something that cannot be used', async () => {
  const b = browser()
  const { error } = console
  console.error = () => {}

  try {
    for (const reply of [null, { reading: { sectors: ['technology'] } }]) {
      interpreter.reply = reply as unknown as Interpretation
      const res = await b.post('/describe', { description: BAKERY })
      assert.equal(res.status, 503)
      assert.match(await res.text(), /Sorry, we could not read your description/)
    }

    // A reading that is missing is treated as nothing read.
    interpreter.reply = { understood: true, reading: null } as unknown as Interpretation
    assertRedirect(await b.post('/describe', { description: BAKERY }), '/postcode')
  } finally {
    console.error = error
  }
})

test('the postcode page asks if the postcode look-up fails, and the description is not logged', async () => {
  const failing = await startServer(
    {},
    {
      interpreter,
      postcodes: {
        find: async () => {
          throw new LoggableError('postcodes.io returned 500')
        },
      },
    },
  )
  const logged: string[] = []
  const { error } = console
  console.error = (...args: unknown[]) => {
    logged.push(args.join(' '))
  }

  try {
    interpreter.reads(EVERYTHING)
    assertRedirect(await new Browser(failing.baseUrl).post('/describe', { description: BAKERY }), '/postcode')
  } finally {
    console.error = error
    failing.close()
  }

  assert.deepEqual(logged, ['A postcode the visitor wrote could not be looked up: postcodes.io returned 500'])
})

test('an error that quotes what the visitor wrote is logged by its kind alone', async () => {
  const quoting = (): Error => new TypeError(`Could not read: ${BAKERY} at M60 2LA`)
  const failing = await startServer(
    {},
    {
      interpreter,
      postcodes: {
        find: async () => {
          throw quoting()
        },
      },
    },
  )
  const logged: string[] = []
  const { error } = console
  console.error = (...args: unknown[]) => {
    logged.push(args.join(' '))
  }

  try {
    const b = new Browser(failing.baseUrl)

    // The AI step fails on the description, then on a reply.
    interpreter.reply = quoting()
    assert.equal((await b.post('/describe', { description: BAKERY })).status, 503)

    interpreter.reads({ sectors: ['hospitality'] }, { about: ['purposes'], question: 'What is the money for?' })
    await b.post('/describe', { description: BAKERY })
    interpreter.reply = quoting()
    assert.equal((await submitReply(b, { reply: 'A bigger oven' })).status, 503)

    // The postcode look-up fails.
    interpreter.reads(EVERYTHING)
    assertRedirect(await b.post('/describe', { description: BAKERY }), '/postcode')
  } finally {
    console.error = error
    failing.close()
  }

  assert.deepEqual(logged, [
    'The AI step could not read your description: an unexpected TypeError',
    'The AI step could not read your answer: an unexpected TypeError',
    'A postcode the visitor wrote could not be looked up: an unexpected TypeError',
  ])
})

// Follow-up questions

const SPEND: NextQuestion = { about: ['purposes'], question: 'What would you spend the money on?' }
const HOW_MUCH: NextQuestion = { about: ['amounts'], question: 'Roughly how much will the new staff cost?' }
const SOFTWARE = 'I run a small software company and need money to grow'

test('a follow-up question is only used if it is short and about an answer that is still needed', () => {
  const answers: Answers = { route: 'describe', sectors: ['technology'], matchFunding: 'yes' }

  assert.equal(usableQuestion(SPEND, answers), 'What would you spend the money on?')
  assert.equal(
    usableQuestion({ about: ['sectors', 'amounts'], question: '  How much,\n and when? ' }, answers),
    'How much, and when?',
  )

  // Already answered, does not apply, or not something the AI step may ask.
  assert.equal(usableQuestion({ about: ['sectors'], question: 'What does your business do?' }, answers), undefined)
  assert.equal(usableQuestion({ about: ['equity'], question: 'Are you open to investors?' }, answers), undefined)
  assert.equal(
    usableQuestion({ about: ['equity'], question: 'Are you open to investors?' }, { ...answers, matchFunding: 'no' }),
    'Are you open to investors?',
  )
  assert.equal(usableQuestion({ about: ['postcode'], question: 'Where are you based?' }, answers), undefined)
  assert.equal(
    usableQuestion(
      { about: ['premisesInArea'], question: 'Is the property nearby?' },
      { ...answers, purposes: ['premises'] },
    ),
    undefined,
  )
  assert.equal(usableQuestion({ about: [], question: 'What is your name?' }, answers), undefined)

  // Too long, empty, or not in the right form.
  assert.equal(usableQuestion({ about: ['amounts'], question: 'a'.repeat(301) }, answers), undefined)
  assert.equal(usableQuestion({ about: ['amounts'], question: ' ' }, answers), undefined)
  assert.equal(usableQuestion({ about: 'amounts', question: 'How much?' }, answers), undefined)
  assert.equal(usableQuestion({ about: ['amounts'] }, answers), undefined)
  assert.equal(usableQuestion('How much?', answers), undefined)
  assert.equal(usableQuestion(undefined, answers), undefined)
})

test('follow-up questions are asked one at a time, and the replies are read', async () => {
  const b = browser()

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')

  let body = await (await b.get('/describe/question')).text()
  assert.match(body, /<title>What would you spend the money on\? – Find funding for your business – GOV.UK<\/title>/)
  assert.match(
    body,
    /<h1 class="govuk-label-wrapper">\s*<label class="govuk-label govuk-label--l" for="reply">\s*What would you spend the money on\?/,
  )
  assert.match(body, /AI wrote this question from your description\. Do not include personal information/)
  assert.match(
    body,
    /<textarea[^>]*name="reply"[^>]*autocomplete="off"/,
    'the browser does not put an earlier reply back on Back',
  )
  assert.match(body, /name="skip"[^>]*>\s*Skip this question/)
  assert.match(body, /href="\/describe" class="govuk-back-link"/)

  interpreter.reads({ sectors: ['technology'], purposes: ['hire-staff'] }, HOW_MUCH)
  assertRedirect(await submitReply(b, { reply: 'Two more developers' }), '/describe/question')
  assert.deepEqual(interpreter.calls.at(-1)?.exchanges, [{ question: SPEND.question, reply: 'Two more developers' }])
  assert.equal(interpreter.calls.at(-1)?.description, SOFTWARE)

  body = await (await b.get('/describe/question')).text()
  assert.match(body, /Roughly how much will the new staff cost\?/)

  // What is read this time replaces what was read before. A postcode in a
  // reply is looked up, and nothing more is asked once nothing is offered.
  interpreter.reads({
    sectors: ['technology'],
    purposes: ['hire-staff', 'new-product'],
    amounts: ['50k-to-150k'],
    postcode: 'LS1 1UR',
  })
  assertRedirect(await submitReply(b, { reply: 'About £90,000. We are at LS1 1UR.' }), '/confirm-area')
  assert.deepEqual(interpreter.calls.at(-1)?.exchanges, [
    { question: SPEND.question, reply: 'Two more developers' },
    { question: HOW_MUCH.question, reply: 'About £90,000. We are at LS1 1UR.' },
  ])

  assertRedirect(await b.get('/describe/question'), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/timeframe')
  assertRedirect(await b.post('/timeframe', { timeframe: 'no-fixed-date' }), '/match-funding')
  assertRedirect(await b.post('/match-funding', { matchFunding: 'yes' }), '/check-answers')

  body = await (await b.get('/check-answers')).text()
  assert.match(body, /Leeds \(LS1 1UR\)/)
  assert.match(body, /Hire staff<br>Develop a new product or service/)
  assert.match(body, /£50,001 to £150,000/)
})

test('a later reading replaces answers it gives, and keeps the ones it leaves out', async () => {
  const b = browser()

  interpreter.reads(
    { sectors: ['technology'], amounts: ['up-to-10k'], matchFunding: 'yes', postcode: 'M60 2LA' },
    SPEND,
  )
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')

  // The amount is given again, the sector is left out, and whether the
  // business can cover part of the costs fails the checks.
  interpreter.reads({
    purposes: ['hire-staff'],
    amounts: ['10k-to-25k'],
    matchFunding: 'perhaps',
    timeframe: 'no-fixed-date',
    postcode: 'LS1 1UR',
  })
  assertRedirect(await submitReply(b, { reply: 'Staff. Nearer £20,000.' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/check-answers')

  const body = await (await b.get('/check-answers')).text()
  assert.match(body, /Technology/)
  assert.match(body, /Hire staff/)
  assert.match(body, /£10,001 to £25,000/)
  assert.doesNotMatch(body, /Up to £10,000/)
  assert.match(body, /Can cover part of the costs\s*<\/dt>\s*<dd class="govuk-summary-list__value">\s*Yes/)
  // The area already found is kept.
  assert.match(body, /Manchester \(M60 2LA\)/)
})

test('a follow-up question is shown as plain text', async () => {
  const b = browser()

  interpreter.reads(
    { sectors: ['technology'] },
    { about: ['purposes'], question: 'Is the money for "Fish & Chips", or the shop\'s fit-out?' },
  )
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')

  const body = await (await b.get('/describe/question')).text()
  assert.match(body, /<title>Is the money for &quot;Fish &amp; Chips&quot;, or the shop&#39;s fit-out\? – Find funding/)
  assert.match(body, /for="reply">\s*Is the money for &quot;Fish &amp; Chips&quot;, or the shop&#39;s fit-out\?/)
  assert.doesNotMatch(body, /"Fish & Chips"/)
})

test('answering a normal page ends a follow-up question that is still waiting', async () => {
  const b = browser()
  const calls = interpreter.calls.length

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')

  // The visitor goes to the postcode page without answering or skipping.
  assertRedirect(await b.post('/postcode', { postcode: 'M60 2LA' }), '/confirm-area')
  assertRedirect(await b.get('/describe/question'), '/confirm-area')
  assertRedirect(await submitReply(b, { reply: 'Two more developers' }), '/confirm-area')
  assert.equal(interpreter.calls.length, calls + 1)
})

test('no more than 3 follow-up questions are asked', async () => {
  const b = browser()
  const calls = interpreter.calls.length

  // The AI step keeps asking, but the fourth question is not used.
  interpreter.reads({ sectors: ['technology'] }, SPEND)
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')
  assertRedirect(await submitReply(b, { reply: 'One' }), '/describe/question')
  assertRedirect(await submitReply(b, { reply: 'Two' }), '/describe/question')
  assertRedirect(await submitReply(b, { reply: 'Three' }), '/postcode')

  assert.equal(interpreter.calls.length, calls + 4)
  assertRedirect(await b.get('/describe/question'), '/postcode')
  assertRedirect(await submitReply(b, { reply: 'Four' }), '/postcode')
  assert.equal(interpreter.calls.length, calls + 4)
})

test('a reply from a page showing an earlier question is not read as the reply to the next one', async () => {
  const b = browser()
  const shown = async (): Promise<string> =>
    / name="asked" value="([^"]*)"/.exec(await (await b.get('/describe/question')).text())?.[1] ?? ''

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')
  const first = await shown()
  assert.match(first, /^[0-9a-f]{16}$/)

  // The first question is answered in one tab, so the second is now waiting.
  interpreter.reads({ sectors: ['technology'], purposes: ['hire-staff'] }, HOW_MUCH)
  assertRedirect(await submitReply(b, { reply: 'Two more developers' }), '/describe/question')
  const calls = interpreter.calls.length
  const second = await shown()
  assert.notEqual(second, first)

  // Another tab still shows the first question. Its reply and its Skip
  // button are for that question, so they are not used. Nor is a reply that
  // does not say which question it is for.
  assertRedirect(await b.post('/describe/question', { asked: first, reply: 'Hiring two people' }), '/describe/question')
  assertRedirect(await b.post('/describe/question', { asked: first, skip: 'yes' }), '/describe/question')
  assertRedirect(await b.post('/describe/question', { reply: 'About £90,000' }), '/describe/question')
  assert.equal(interpreter.calls.length, calls)
  assert.match(await (await b.get('/describe/question')).text(), /Roughly how much will the new staff cost\?/)

  // The same wording asked again is a different question.
  assertRedirect(await submitReply(b, { reply: 'Not sure yet' }), '/describe/question')
  assert.equal(interpreter.calls.length, calls + 1)
  assert.match(await (await b.get('/describe/question')).text(), /Roughly how much will the new staff cost\?/)
  assert.notEqual(await shown(), second)
  assertRedirect(await b.post('/describe/question', { asked: second, reply: 'About £90,000' }), '/describe/question')
  assert.equal(interpreter.calls.length, calls + 1)
})

test('a follow-up question that cannot be used is not asked', async () => {
  const b = browser()

  interpreter.reads(
    { sectors: ['technology'] },
    { about: ['sectors'], question: 'What is your name and phone number?' },
  )
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/postcode')
  assertRedirect(await b.get('/describe/question'), '/postcode')
})

test('follow-up questions can be turned off', async () => {
  const off = await startServer({ describeMaxQuestions: 0 }, { interpreter })

  try {
    interpreter.reads({ sectors: ['technology'] }, SPEND)
    assertRedirect(await new Browser(off.baseUrl).post('/describe', { description: SOFTWARE }), '/postcode')
  } finally {
    off.close()
  }
})

test('skipping a follow-up question ends them, and the normal pages ask instead', async () => {
  const b = browser()
  const calls = interpreter.calls.length

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  assertRedirect(await b.post('/describe', { description: SOFTWARE }), '/describe/question')
  assertRedirect(await submitReply(b, { reply: 'Some text that is not sent', skip: 'yes' }), '/postcode')

  assert.equal(interpreter.calls.length, calls + 1)
  assertRedirect(await b.get('/describe/question'), '/postcode')
  assertRedirect(await b.post('/postcode', { postcode: 'M60 2LA' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/purpose')
})

test('a reply is needed, and cannot be too long', async () => {
  const b = browser()

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  await b.post('/describe', { description: SOFTWARE })
  const calls = interpreter.calls.length

  for (const [reply, error] of [
    ['', 'Enter an answer, or skip this question'],
    ['a'.repeat(501), 'Answer must be 500 characters or fewer'],
  ]) {
    const res = await submitReply(b, { reply })
    assert.equal(res.status, 400)
    const body = await res.text()
    assert.match(body, /<title>Error: What would you spend the money on\?/)
    assert.match(body, new RegExp(`href="#reply">${error}`))
  }
  assert.equal(interpreter.calls.length, calls)
})

test('a reply that is not understood can be given again', async () => {
  const b = browser()

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  await b.post('/describe', { description: SOFTWARE })

  interpreter.reply = { understood: false, reading: { purposes: ['equipment'] } }
  const res = await submitReply(b, { reply: 'Why do you want to know? <b>' })
  assert.equal(res.status, 400)
  const body = await res.text()
  assert.match(body, /href="#reply">We could not work out your answer\. Say it another way, or skip this question/)
  assert.match(body, />Why do you want to know\? &lt;b&gt;<\/textarea>/)

  interpreter.reads({ sectors: ['technology'], purposes: ['hire-staff'] })
  assertRedirect(await submitReply(b, { reply: 'Two more developers' }), '/postcode')
})

test('the normal pages take over if the AI step fails on a reply, and the reply is not logged', async () => {
  const b = browser()
  const logged: string[] = []
  const { error } = console

  interpreter.reads({ sectors: ['technology'] }, SPEND)
  await b.post('/describe', { description: SOFTWARE })
  console.error = (...args: unknown[]) => {
    logged.push(args.join(' '))
  }

  try {
    interpreter.reply = new LoggableError('The AI service took too long')
    const res = await submitReply(b, { reply: 'Two more developers' })
    assert.equal(res.status, 503)
    const body = await res.text()
    assert.match(body, /<h1 class="govuk-heading-l">Sorry, we could not read your answer<\/h1>/)
    assert.match(body, /href="\/postcode"[^>]*>\s*Continue/)
  } finally {
    console.error = error
  }

  assert.deepEqual(logged, ['The AI step could not read your answer: The AI service took too long'])

  // The question is not asked again, and the earlier answers are kept.
  assertRedirect(await b.get('/describe/question'), '/postcode')
  assertRedirect(await b.post('/postcode', { postcode: 'M60 2LA' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/purpose')
})

test('the follow-up question page needs a question to answer', async () => {
  const b = browser()

  assertRedirect(await b.get('/describe/question'), '/describe')
  assertRedirect(await submitReply(b, { reply: 'An answer' }), '/describe')

  await describeEverything(b)
  assertRedirect(await b.get('/describe/question'), '/check-answers')
})

test('an emailed link does not hold the replies to follow-up questions', async () => {
  const b = browser()

  interpreter.reads(
    { ...EVERYTHING, amounts: undefined },
    { about: ['amounts'], question: 'Roughly how much will the new oven cost?' },
  )
  assertRedirect(await b.post('/describe', { description: BAKERY }), '/describe/question')
  interpreter.reads(EVERYTHING)
  assertRedirect(await submitReply(b, { reply: 'About forty thousand pounds' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/check-answers')

  assert.equal((await b.post('/save-results', { email: 'name@example.com' })).status, 200)

  const token = new URL(notify.sent.at(-1)?.personalisation.link ?? '').pathname.replace('/saved-results/', '')
  const answers = decryptAnswers(token, 'test-session-secret')
  assert.equal(answers?.followUps, undefined)
  assert.equal(answers?.description, undefined)
  assert.deepEqual(answers?.amounts, ['25k-to-50k'])
})

test('the made-up AI step can be used from start to results, and the page says it is made up', async () => {
  const local = await startServer({}, { interpreter: new MadeUpInterpreter() })

  try {
    const b = new Browser(local.baseUrl)
    assert.match(await (await b.get('/describe')).text(), /This is using a made-up AI step/)

    assertRedirect(
      await b.post('/describe', { description: `${BAKERY} Our postcode is M60 2LA.` }),
      '/describe/question',
    )

    const body = await (await b.get('/describe/question')).text()
    assert.match(body, /In how many months do you need the funding\?/)
    assert.match(body, /This question comes from a made-up AI step/)

    assertRedirect(await submitReply(b, { reply: 'In about 5 months' }), '/confirm-area')
    assertRedirect(await b.post('/confirm-area'), '/check-answers')
    assert.match(await (await b.get('/check-answers')).text(), /In 4 to 6 months/)
    assert.equal((await b.get('/results')).status, 200)
  } finally {
    local.close()
  }
})
