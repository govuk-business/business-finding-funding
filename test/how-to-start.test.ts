import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Interpreter } from '../server/data/interpreter/interpreter'
import { Browser, startServer, type TestServer } from './helpers'

// With START_CHOICE turned on, "Start now" asks the visitor how they want to
// tell us about their business, instead of the start page offering the
// description route as a link.

const interpreter: Interpreter = {
  madeUp: false,
  interpret: async () => ({ understood: true, reading: {} }),
}

let server: TestServer

before(async () => {
  server = await startServer({ startChoice: true }, { interpreter })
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

// Returns what was written to the log while running.
async function logged(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => {
    lines.push(args.join(' '))
  }
  try {
    await run()
  } finally {
    console.log = original
  }
  return lines
}

const CHECKED = (value: string): RegExp => new RegExp(`value="${value}" checked`)

test('the start page does not also offer the description route', async () => {
  const body = await (await browser().get('/')).text()

  assert.match(body, /href="\/start"[^>]*>\s*Start now/)
  assert.doesNotMatch(body, /Describe your business instead/)
})

test('"Start now" deletes earlier answers, then asks how to start, with nothing chosen', async () => {
  const b = browser()
  await b.post('/describe', { description: 'We are a bakery. We want a bigger oven.' })

  assertRedirect(await b.get('/start'), '/how-to-start')
  assert.doesNotMatch(await (await b.get('/describe')).text(), /bigger oven/)

  const body = await (await b.get('/how-to-start')).text()
  assert.match(
    body,
    /<title>How do you want to tell us about your business\? – Find funding for your business – GOV.UK<\/title>/,
  )
  assert.match(body, /<h1 class="govuk-fieldset__heading">\s*How do you want to tell us about your business\?/)
  assert.match(body, /value="questions"/)
  assert.match(body, /Answer a few questions/)
  assert.match(body, /value="describe"/)
  assert.match(body, /Describe it in your own words/)
  assert.match(body, /We use artificial intelligence \(AI\) to read it/)
  assert.doesNotMatch(body, / checked/)
  assert.match(body, /href="\/" class="govuk-back-link"/)
})

test('a choice is needed', async () => {
  for (const form of [{}, { route: 'something-else' }] as Array<Record<string, string>>) {
    const res = await browser().post('/how-to-start', form)
    assert.equal(res.status, 400)

    const body = await res.text()
    assert.match(body, /<title>Error: How do you want to tell us about your business\?/)
    assert.match(body, /<a href="#route">Select how you want to tell us about your business<\/a>/)
    assert.match(body, /id="route-error"/)
  }
})

test('answering the questions goes to the first question, which links back to the choice', async () => {
  const b = browser()
  let res: Response | undefined
  const lines = await logged(async () => {
    res = await b.post('/how-to-start', { route: 'questions' })
  })

  assertRedirect(res as Response, '/business-name')
  assert.deepEqual(lines, ['How to start: questions'])
  assert.match(await (await b.get('/business-name')).text(), /href="\/how-to-start" class="govuk-back-link"/)

  // Coming back shows the route already taken.
  await b.post('/business-name', { companyName: 'example' })
  assert.match(await (await b.get('/how-to-start')).text(), CHECKED('questions'))
})

test('describing the business goes to the description page, which links back to the choice', async () => {
  const b = browser()
  let res: Response | undefined
  const lines = await logged(async () => {
    res = await b.post('/how-to-start', { route: 'describe' })
  })

  assertRedirect(res as Response, '/describe')
  assert.deepEqual(lines, ['How to start: describe'])
  assert.match(await (await b.get('/describe')).text(), /href="\/how-to-start" class="govuk-back-link"/)

  await b.post('/describe', { description: 'We are a bakery. We want a bigger oven.' })
  assert.match(await (await b.get('/how-to-start')).text(), CHECKED('describe'))
})

test('with the choice turned off, the start page is as before', async () => {
  const site = await startServer({}, { interpreter })

  try {
    const b = new Browser(site.baseUrl)
    assert.match(await (await b.get('/')).text(), /href="\/start\/describe">describe your business in your own words/)
    assertRedirect(await b.get('/start'), '/business-name')
    assertRedirect(await b.get('/how-to-start'), '/business-name')
    assertRedirect(await b.post('/how-to-start', { route: 'describe' }), '/business-name')
    assert.match(await (await b.get('/business-name')).text(), /href="\/" class="govuk-back-link"/)
    assert.match(await (await b.get('/describe')).text(), /href="\/" class="govuk-back-link"/)
  } finally {
    site.close()
  }
})

test('without the description route there is nothing to choose', async () => {
  const site = await startServer({ startChoice: true })

  try {
    const b = new Browser(site.baseUrl)
    assert.doesNotMatch(await (await b.get('/')).text(), /describe your business/i)
    assertRedirect(await b.get('/start'), '/business-name')
    assertRedirect(await b.get('/how-to-start'), '/business-name')
    assert.match(await (await b.get('/business-name')).text(), /href="\/" class="govuk-back-link"/)
  } finally {
    site.close()
  }
})
