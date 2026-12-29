import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { MemoryAccessLinks } from '../server/data/accessLinks'
import type { Conversation, Interpretation, Interpreter } from '../server/data/interpreter/interpreter'
import { Browser, startServer, type TestServer } from './helpers'

const PASSWORD = 'test-password'

class CountingInterpreter implements Interpreter {
  readonly madeUp = false

  calls = 0

  async interpret(_conversation: Conversation): Promise<Interpretation> {
    this.calls += 1
    return { understood: true, reading: {} } as Interpretation
  }
}

let interpreter: CountingInterpreter
let links: MemoryAccessLinks
let server: TestServer

beforeEach(async () => {
  interpreter = new CountingInterpreter()
  links = new MemoryAccessLinks()
  server = await startServer({ sitePassword: PASSWORD }, { accessLinks: links, interpreter })
})

afterEach(() => {
  server.close()
})

async function participant(): Promise<Browser> {
  const b = new Browser(server.baseUrl)
  await b.post(`/access/${await links.create({ label: 'a', days: 1, uses: 1 })}`)
  return b
}

async function team(): Promise<Browser> {
  const b = new Browser(server.baseUrl)
  await b.post('/password', { password: PASSWORD, returnUrl: '/' })
  return b
}

async function pagesUntilRefused(b: Browser): Promise<number> {
  for (let shown = 0; shown < 500; shown += 1) {
    if ((await b.get('/')).status === 429) return shown
  }
  return assert.fail('never refused')
}

async function describe(b: Browser): Promise<number> {
  return (await b.post('/describe', { description: 'A bakery that needs an oven' })).status
}

test('someone with an access link can ask for 60 pages a minute, without affecting anyone else', async () => {
  const first = await participant()
  const second = await participant()

  assert.equal(await pagesUntilRefused(first), 60)

  const refused = await first.get('/')
  assert.equal(refused.status, 429)
  assert.equal(refused.headers.get('retry-after'), '60')
  assert.match(await refused.text(), /You have asked for too many pages/)
  assert.equal((await first.get('/assets/govuk-frontend.min.css')).status, 200)
  assert.equal((await second.get('/')).status, 200)
  assert.equal((await (await team()).get('/')).status, 200)
})

test('the team can ask for more pages, counted together from one IP address', async () => {
  const first = await team()
  const second = await team()

  // The password page has its own limit, so signing in is not counted.
  assert.equal(await pagesUntilRefused(first), 120)
  assert.equal((await second.get('/')).status, 429)
  assert.equal((await fetch(`${server.baseUrl}/health`)).status, 200)
})

test('someone with an access link can use the AI step 20 times an hour, and then has the normal questions', async () => {
  const first = await participant()
  const second = await participant()
  const { error } = console
  const logged: string[] = []
  console.error = (line: unknown) => {
    logged.push(String(line))
  }

  try {
    for (let i = 0; i < 20; i += 1) assert.equal(await describe(first), 302)
    assert.equal(await describe(first), 503)
  } finally {
    console.error = error
  }

  assert.equal(interpreter.calls, 20)
  assert.match(logged.join('\n'), /One visitor has reached the limit of calls to the AI step/)
  assert.equal((await first.get('/business-name')).status, 200)
  assert.equal(await describe(second), 302)
})

test('the limits are off when running locally without the password', async () => {
  const local = await startServer({}, { interpreter })
  try {
    const b = new Browser(local.baseUrl)
    for (let i = 0; i < 130; i += 1) assert.equal((await b.get('/')).status, 200)
    for (let i = 0; i < 61; i += 1) assert.equal(await describe(b), 302)
  } finally {
    local.close()
  }
})
