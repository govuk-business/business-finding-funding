import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Interpreter } from '../server/data/interpreter/interpreter'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

// Pages that may show a visitor's answers tell the browser not to keep a
// copy, so its Back button cannot show answers that have been deleted.

const interpreter: Interpreter = {
  madeUp: false,
  interpret: async () => ({ understood: true, reading: {} }),
}

let server: TestServer

before(async () => {
  server = await startServer({}, { interpreter })
})

after(() => {
  server.close()
})

const RELOADS_ON_BACK = /addEventListener\('pageshow'/

function assertNotKept(res: Response, page: string): void {
  assert.equal(res.headers.get('cache-control'), 'no-store', `${page} should not be kept by the browser`)
}

test('every page with answers on it tells the browser not to keep it, and asks again on Back', async () => {
  const b = new Browser(server.baseUrl)
  await answerEverything(b)

  for (const page of [
    '/business-name',
    '/select-business',
    '/confirm-business',
    '/sector',
    '/purpose',
    '/check-answers',
    '/results',
    '/shortlist',
    '/save-results',
    '/describe',
  ]) {
    const res = await b.get(page)
    assert.equal(res.status, 200, `expected ${page} to be shown`)
    assertNotKept(res, page)
    assert.match(
      await res.text(),
      RELOADS_ON_BACK,
      `${page} should ask the service again if the browser shows its own copy`,
    )
  }
})

test('the company name box is not filled in again by the browser', async () => {
  // The first question is shown even with no answers, so it is the one
  // page a browser could put an earlier company name back into on Back.
  const body = await (await new Browser(server.baseUrl).get('/business-name')).text()
  assert.match(body, /<input[^>]*name="companyName"[^>]*autocomplete="off"/)
})

test('pages shown after a form is sent, and redirects, are not kept either', async () => {
  const b = new Browser(server.baseUrl)

  const error = await b.post('/describe', { description: '' })
  assert.equal(error.status, 400)
  assertNotKept(error, 'the description page with an error')

  assertNotKept(await b.post('/business-name', { companyName: 'example' }), 'the redirect after a company name')
  assertNotKept(await b.get('/saved-results/not-a-real-link'), 'the page for a link that does not work')
})

test('pages without answers can still be kept', async () => {
  const start = await fetch(`${server.baseUrl}/`)
  assert.equal(start.headers.get('cache-control'), null)
  assert.doesNotMatch(await start.text(), RELOADS_ON_BACK)

  const styles = await fetch(`${server.baseUrl}/assets/govuk-frontend.min.css`)
  assert.notEqual(styles.headers.get('cache-control'), 'no-store')
})
