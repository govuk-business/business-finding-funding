import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { checkedAnswers, type Interpretation, type Interpreter, type Reading } from '../src/describe/interpreter'
import { MadeUpInterpreter } from '../src/describe/made-up'
import { decryptAnswers } from '../src/funding/results-link'
import type { Answers } from '../src/journey/answers'
import { canVisit, nextPath, previousPath, tidy } from '../src/journey/steps'
import { FakeNotify } from '../src/notify'
import type { Area } from '../src/postcodes'
import { Browser, startServer, type TestServer } from './helpers'

const MANCHESTER: Area = { postcode: 'M60 2LA', localAuthority: 'Manchester', localAuthorityCode: 'E08000003', region: 'North West', country: 'England' }

const BAKERY = 'We are a bakery. We want a bigger oven and two apprentices. It will cost about £40,000 and we can put in some of our own money.'

const EVERYTHING: Reading = {
  sectors: ['hospitality', 'manufacturing'],
  purposes: ['equipment', 'hire-staff'],
  amounts: ['25k-to-50k'],
  timeframe: '4-to-6-months',
  matchFunding: 'yes',
  postcode: 'm602la'
}

// Stands in for the AI step, and returns whatever the test sets.
class ScriptedInterpreter implements Interpreter {
  readonly madeUp = false
  reply: Interpretation | Error = { understood: true, reading: {} }
  readonly calls: Array<{ description: string, today: string }> = []

  async interpret (description: string, today: string): Promise<Interpretation> {
    this.calls.push({ description, today })
    if (this.reply instanceof Error) throw this.reply
    return this.reply
  }

  reads (reading: Reading): void {
    this.reply = { understood: true, reading }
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

function browser (): Browser {
  return new Browser(server.baseUrl)
}

function assertRedirect (res: Response, location: string): void {
  assert.equal(res.status, 302, `expected a redirect to ${location}`)
  assert.equal(res.headers.get('location'), location)
}

// Describes a business that gives every answer, and confirms the area.
async function describeEverything (b: Browser): Promise<void> {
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
    matchFunding: 'yes'
  }
  assert.equal(nextPath(complete), '/check-answers')
  assert.deepEqual(tidy(complete), complete)
})

test('company answers are removed on the description route', () => {
  const company = { number: '00000001', name: 'EXAMPLE BAKERY LIMITED', status: 'active', addressLines: [], postcode: 'M60 2LA', sicCodes: [] }

  assert.deepEqual(
    tidy({ route: 'describe', description: BAKERY, companySearch: 'example', company, companyConfirmed: true, useRegisteredAddress: true, area: MANCHESTER }),
    { route: 'describe', description: BAKERY, area: MANCHESTER }
  )
})

// Checking what the AI step returns

test('answers from the AI step go through the same checks as the question pages', () => {
  assert.deepEqual(checkedAnswers(EVERYTHING), {
    sectors: ['hospitality', 'manufacturing'],
    purposes: ['equipment', 'hire-staff'],
    amounts: ['25k-to-50k'],
    timeframe: '4-to-6-months',
    matchFunding: 'yes'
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
})

test('the made-up AI step picks out key words and figures', async () => {
  const madeUp = new MadeUpInterpreter()

  assert.deepEqual(await madeUp.interpret(`${BAKERY} We are at M60 2LA and do not want any investors.`), {
    understood: true,
    reading: {
      sectors: ['hospitality'],
      purposes: ['hire-staff', 'equipment'],
      amounts: ['25k-to-50k'],
      matchFunding: 'yes',
      equity: 'no',
      postcode: 'm60 2la'
    }
  })
  assert.deepEqual((await madeUp.interpret('We need £8k and then about £1.5 million')).reading.amounts, ['up-to-10k', 'over-250k'])
  assert.deepEqual(await madeUp.interpret('What is the weather like today?'), { understood: false, reading: {} })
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

  assert.match(await (await b.get('/')).text(), /href="\/describe">describe your business in your own words<\/a>/)

  const body = await (await b.get('/describe')).text()
  assert.match(body, /<title>Tell us about your business and what you need funding for – Find funding for your business – GOV.UK<\/title>/)
  assert.match(body, /We use artificial intelligence \(AI\) to read what you write/)
  assert.match(body, /Do not include personal information/)
  assert.match(body, /<textarea[^>]*name="description"/)
  assert.match(body, /href="\/" class="govuk-back-link"/)
  assert.match(body, /href="\/business-name">answer the questions instead/)
  assert.doesNotMatch(body, /made-up AI step/)
})

test('a description is needed, and cannot be too long', async () => {
  const b = browser()
  const calls = interpreter.calls.length

  for (const [description, error] of [
    ['  ', 'Enter a description of your business and what you need funding for'],
    ['a'.repeat(1201), 'Description must be 1,200 characters or fewer']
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
  assertRedirect(await b.post('/describe', { description: 'I run a small software company and need money to grow' }), '/postcode')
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
  const error = console.error
  console.error = (...args: unknown[]) => { logged.push(args.join(' ')) }

  try {
    interpreter.reply = new Error('The AI service took too long')
    const res = await b.post('/describe', { description: BAKERY })
    assert.equal(res.status, 503)
    const body = await res.text()
    assert.match(body, /<h1 class="govuk-heading-l">Sorry, we could not read your description<\/h1>/)
    assert.match(body, /href="\/postcode"[^>]*>\s*Continue/)
    assert.match(body, /href="\/describe">Try again/)
  } finally {
    console.error = error
  }

  assert.deepEqual(logged, ['The AI step could not read a description: The AI service took too long'])

  assertRedirect(await b.post('/postcode', { postcode: 'M60 2LA' }), '/confirm-area')
  assertRedirect(await b.post('/confirm-area'), '/sector')
})

test('Start now leaves the description route and starts the questions', async () => {
  const b = browser()
  await describeEverything(b)

  assert.equal((await b.get('/business-name')).status, 200)
  assertRedirect(await b.get('/check-answers'), '/business-name')
  assert.doesNotMatch(await (await b.get('/describe')).text(), /We are a bakery/)

  assertRedirect(await b.post('/business-name', { companyName: 'example' }), '/select-business')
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

test('the made-up AI step can be used from start to results, and the page says it is made up', async () => {
  const local = await startServer({}, { interpreter: new MadeUpInterpreter() })

  try {
    const b = new Browser(local.baseUrl)
    assert.match(await (await b.get('/describe')).text(), /This is using a made-up AI step/)

    assertRedirect(await b.post('/describe', { description: `${BAKERY} Our postcode is M60 2LA.` }), '/confirm-area')
    assertRedirect(await b.post('/confirm-area'), '/timeframe')
    assertRedirect(await b.post('/timeframe', { timeframe: '4-to-6-months' }), '/check-answers')
    assert.equal((await b.get('/results')).status, 200)
  } finally {
    local.close()
  }
})
