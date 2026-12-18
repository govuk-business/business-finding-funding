import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Interpreter } from '../server/data/interpreter/interpreter'
import { MemoryStore } from '../server/middleware/session'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

// The start page's links delete any answers from an earlier visit, so the
// next person to use the same browser cannot see them.

const DESCRIPTION = 'We are a bakery in Manchester. We want a bigger oven.'

const interpreter: Interpreter = {
  madeUp: false,
  interpret: async () => ({ understood: true, reading: {} }),
}

let server: TestServer
const sessions = new MemoryStore()

before(async () => {
  server = await startServer({}, { sessions, interpreter })
})

after(() => {
  server.close()
})

function assertRedirect(res: Response, location: string): void {
  assert.equal(res.status, 302, `expected a redirect to ${location}`)
  assert.equal(res.headers.get('location'), location)
}

function sessionIdOf(b: Browser): string {
  const [id] = (b.cookie('session') ?? '').split('.')
  assert.ok(id, 'expected a session cookie')
  return id
}

test('"Start now" deletes the answers from an earlier visit', async () => {
  const b = new Browser(server.baseUrl)
  await answerEverything(b)
  const id = sessionIdOf(b)
  assert.ok(await sessions.get(id), 'the answers were saved')

  assertRedirect(await b.get('/start'), '/business-name')

  assert.equal(await sessions.get(id), undefined, 'the answers are deleted, not just forgotten by the browser')
  assert.equal(b.cookie('session'), '', 'the cookie is removed')

  const firstQuestion = await (await b.get('/business-name')).text()
  assert.doesNotMatch(firstQuestion, /value="example"/)
  assertRedirect(await b.get('/results'), '/business-name')
})

test('the link to describe your business deletes an earlier description', async () => {
  const b = new Browser(server.baseUrl)
  await b.post('/describe', { description: DESCRIPTION })
  const id = sessionIdOf(b)

  assertRedirect(await b.get('/start/describe'), '/describe')

  assert.equal(await sessions.get(id), undefined)
  assert.doesNotMatch(await (await b.get('/describe')).text(), /bigger oven/)
})

test('the start links work with a slash on the end', async () => {
  assertRedirect(await new Browser(server.baseUrl).get('/start/describe/'), '/describe')
})

test('beginning again with no earlier answers does not give out a cookie', async () => {
  const b = new Browser(server.baseUrl)
  assertRedirect(await b.get('/start'), '/business-name')
  assert.equal(b.cookie('session'), undefined)
})

test('the link to describe your business goes to the questions when the AI step is turned off', async () => {
  const site = await startServer()

  try {
    assertRedirect(await new Browser(site.baseUrl).get('/start/describe'), '/business-name')
  } finally {
    site.close()
  }
})
