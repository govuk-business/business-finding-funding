/* eslint-disable @typescript-eslint/no-explicit-any */
// A log line is JSON of any shape, and the tests read its fields by name.

import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { FundingApi } from '../server/data/funding/source'
import { loadFunding } from '../server/data/funding/schemes'
import { loadConfig } from '../server/config'
import { setLogFormat, withRequestId } from '../logger'
import { NotifyError, missingNotify, type Notify } from '../server/data/notify'
import { MemoryStore } from '../server/data/sessionStore'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

// The request log: one JSON line for each request, in production's format.
// It must never hold anything a visitor typed, a token in an address, a
// query string or an IP address.

let server: TestServer
let lines: string[]
let original: Pick<Console, 'log' | 'warn' | 'error'>

before(async () => {
  server = await startServer()
})

after(() => {
  server.close()
})

beforeEach(() => {
  setLogFormat('json')
  lines = []
  original = { log: console.log, warn: console.warn, error: console.error }
  const capture = (...args: unknown[]): void => {
    lines.push(args.map(String).join(' '))
  }
  Object.assign(console, { log: capture, warn: capture, error: capture })
})

afterEach(() => {
  Object.assign(console, original)
  setLogFormat('text')
})

// The request log's lines. A line is written just after the response is
// sent, so wait for as many as are expected, for up to two seconds. When none
// are expected, give them half a second to arrive before looking.
async function requestLines(expected = 1): Promise<Array<Record<string, any>>> {
  const found = (): Array<Record<string, any>> =>
    lines.map(line => JSON.parse(line)).filter(line => line.url !== undefined)
  const deadline = Date.now() + (expected === 0 ? 500 : 2000)
  while (Date.now() < deadline && (expected === 0 || found().length < expected)) {
    await new Promise(resolve => {
      setTimeout(resolve, 20)
    })
  }
  return found()
}

// Reads the whole response, so the app has finished with the request before
// the test looks at the logs.
async function get(path: string, headers: Record<string, string> = {}, base = server.baseUrl): Promise<Response> {
  const res = await fetch(`${base}${path}`, { headers, redirect: 'manual' })
  await res.arrayBuffer()
  return res
}

function parsed(): Array<Record<string, any>> {
  return lines.map(line => JSON.parse(line))
}

// Waits, for up to two seconds, for the request log line that matches.
async function requestLineWhere(
  matches: (line: Record<string, any>) => boolean,
): Promise<Record<string, any> | undefined> {
  const deadline = Date.now() + 2000
  for (;;) {
    const found = parsed().find(line => line.url !== undefined && matches(line))
    if (found !== undefined || Date.now() >= deadline) return found
    await new Promise(resolve => {
      setTimeout(resolve, 20)
    })
  }
}

test('each page request is logged as one JSON line, with its identifier', async () => {
  const res = await get('/', { 'X-Request-Id': 'page-request-1' })

  assert.equal(res.headers.get('X-Request-Id'), 'page-request-1')
  const [line, ...others] = await requestLines()
  assert.equal(others.length, 0)
  assert.equal(line.log.level, 'INFO')
  assert.equal(line.service.name, 'business-finding-funding')
  assert.equal(line.http.request.id, 'page-request-1')
  assert.equal(line.http.request.method, 'GET')
  assert.equal(line.url.path, '/')
  assert.equal(line.http.response.status_code, 200)
  assert.ok(line.event.duration > 0)
  assert.match(line.message, /^GET \/ 200 in \d+ ms$/)
})

test('a page is logged by its route, so a token in the address is not logged', async () => {
  const secret = 'SECRETRESULTSLINK0123456789'
  await get(`/saved-results/${secret}`)

  const [line] = await requestLines()
  assert.equal(line.url.path, '/saved-results/:token')
  assert.ok(!lines.join('\n').includes(secret))
})

test('the code in an access link is not logged', async () => {
  await get('/access/ZEBRAFINCH-code')

  const [line] = await requestLines()
  assert.equal(line.url.path, '/access/:code')
  assert.ok(!lines.join('\n').includes('ZEBRAFINCH'))
})

test('the query string is not logged', async () => {
  await get('/?postcode=ZX9ZEBRA&name=ZEBRAFINCH')

  const [line] = await requestLines()
  assert.equal(line.url.path, '/')
  assert.equal(line.url.query, undefined)
  assert.ok(!lines.join('\n').includes('ZEBRA'))
})

test('an address that matches no page is logged without the address', async () => {
  const res = await get('/ZEBRAFINCH-typed-address')

  assert.equal(res.status, 404)
  const [line] = await requestLines()
  assert.equal(line.url.path, '(no page)')
  assert.equal(line.http.response.status_code, 404)
  assert.ok(!lines.join('\n').includes('ZEBRAFINCH'))
})

test('the IP address is not logged', async () => {
  await get('/', { 'X-Forwarded-For': '203.0.113.7' })

  const [line] = await requestLines()
  assert.equal(line.client, undefined)
  assert.equal(line.source, undefined)
  assert.ok(!lines.join('\n').includes('203.0.113.7'))
  assert.ok(!lines.join('\n').includes('127.0.0.1'))
})

test('files and health checks are not logged when they work', async () => {
  assert.equal((await get('/assets/govuk-frontend.min.css')).status, 200)
  assert.equal((await get('/health')).status, 200)
  assert.equal((await get('/ping')).status, 200)

  assert.deepEqual(await requestLines(0), [])
})

test('a request identifier that is not a plain identifier is replaced, and one is made when none is sent', async () => {
  const odd = await get('/', { 'X-Request-Id': 'two words","injected":"yes' })
  const none = await get('/')

  for (const res of [odd, none]) {
    assert.match(res.headers.get('X-Request-Id') ?? '', /^[0-9a-f-]{36}$/)
  }
  await requestLines(2)
  assert.ok(!lines.join('\n').includes('injected'))
})

test('other lines logged during a request carry its identifier', async () => {
  const fields = Array.from({ length: 2000 }, (_, i) => `field${i}=x`).join('&')
  const res = await fetch(`${server.baseUrl}/business-name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Request-Id': 'too-many-fields' },
    body: fields,
  })
  await res.arrayBuffer()

  await requestLines()
  const warning = lines.map(line => JSON.parse(line)).find(line => line.log.level === 'WARN')
  assert.equal(warning?.message, 'A request could not be read: 413 parameters.too.many')
  assert.equal(warning?.http.request.id, 'too-many-fields')
})

test('the request identifier is passed to the funding data API', async () => {
  const sent: Array<string | null> = []
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('X-Request-Id'))
    return Response.json(loadFunding())
  }) as unknown as typeof fetch

  await withRequestId('from-a-page', () => new FundingApi('http://api.test', undefined, fetchFn).get())
  await new FundingApi('http://api.test', undefined, fetchFn).get()

  assert.deepEqual(sent, ['from-a-page', null])
})

test('requests are not logged in the text format, which is used locally', async () => {
  setLogFormat('text')
  await get('/')

  await new Promise(resolve => {
    setTimeout(resolve, 200)
  })
  assert.deepEqual(lines, [])
})

test('logs are JSON in production and text otherwise, unless LOG_FORMAT says', () => {
  assert.equal(loadConfig({ NODE_ENV: 'production' }).logFormat, 'json')
  assert.equal(loadConfig({}).logFormat, 'text')
  assert.equal(loadConfig({ NODE_ENV: 'production', LOG_FORMAT: 'text' }).logFormat, 'text')
  assert.equal(loadConfig({ LOG_FORMAT: 'json' }).logFormat, 'json')
  assert.equal(loadConfig({ LOG_FORMAT: 'xml' }).logFormat, 'text')
})

test('files and health checks are logged when they fail, without the address', async () => {
  class UnreachableRedis extends MemoryStore {
    async check(): Promise<void> {
      throw new Error('Redis cannot be reached')
    }
  }
  const failing = await startServer({}, { sessions: new UnreachableRedis() })
  try {
    assert.equal((await get('/assets/ZEBRAFINCH.css')).status, 404)
    assert.equal((await get('/health', {}, failing.baseUrl)).status, 500)
  } finally {
    failing.close()
  }

  const [file, health] = await requestLines(2)
  assert.equal(file.url.path, '(no page)')
  assert.equal(file.http.response.status_code, 404)
  assert.equal(health.url.path, '/health')
  assert.equal(health.http.response.status_code, 500)
  assert.ok(!lines.join('\n').includes('ZEBRAFINCH'))
})

test('the results page passes its request identifier to the funding data API', async () => {
  const sent: Array<string | null> = []
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('X-Request-Id'))
    return Response.json(loadFunding())
  }) as unknown as typeof fetch
  const withApi = await startServer({}, { funding: new FundingApi('http://api.test', undefined, fetchFn) })
  try {
    const b = new Browser(withApi.baseUrl)
    await answerEverything(b)
    const res = await b.get('/results')
    await res.arrayBuffer()

    assert.equal(res.status, 200)
    const results = await requestLineWhere(line => line.url.path === '/results')
    assert.ok(results)
    assert.deepEqual(sent, [results.http.request.id])
  } finally {
    withApi.close()
  }
})

test('a request the visitor gives up on is logged as aborted, without a status', async () => {
  const slowFetch = (async () => {
    await new Promise(resolve => {
      setTimeout(resolve, 300)
    })
    return Response.json(loadFunding())
  }) as unknown as typeof fetch
  const slow = await startServer({}, { funding: new FundingApi('http://api.test', undefined, slowFetch) })
  try {
    const b = new Browser(slow.baseUrl)
    await answerEverything(b)
    lines.length = 0
    const controller = new AbortController()
    const request = fetch(`${slow.baseUrl}/results`, {
      headers: { 'X-Request-Id': 'gave-up', Cookie: b.cookieHeader() },
      signal: controller.signal,
    }).catch(() => undefined)
    setTimeout(() => {
      controller.abort()
    }, 100)
    await request

    const line = await requestLineWhere(l => l.http.request.id === 'gave-up')
    assert.ok(line)
    assert.equal(line.url.path, '/results')
    assert.equal(line.event.outcome, 'unknown')
    assert.equal(line.http.response?.status_code, undefined)
    assert.match(line.message, /^GET \/results aborted in \d+ ms$/)
  } finally {
    await new Promise(resolve => {
      setTimeout(resolve, 400)
    })
    slow.close()
  }
})

test('an email that cannot be sent is logged by its status and error codes, not what Notify said', async () => {
  const failing = (error: Error): Notify => ({
    sendEmail: async () => {
      throw error
    },
  })
  const quoting = new NotifyError(500, [
    { error: 'BadRequestError', message: 'ZEBRAFINCH name@example.com is not valid' },
  ])

  for (const [notify, expected] of [
    [failing(quoting), 'GOV.UK Notify returned 500: BadRequestError'],
    [missingNotify, 'NOTIFY_API_KEY is not set'],
  ] as const) {
    const broken = await startServer({}, { notify })
    try {
      const b = new Browser(broken.baseUrl)
      await answerEverything(b)
      lines.length = 0
      const res = await b.post('/save-results', { email: 'name@example.com' })
      await res.arrayBuffer()

      assert.equal(res.status, 503)
      await requestLines(1)
      // The first line of each: an error is followed by where in the code it happened.
      const errors = parsed()
        .filter(line => line.log.level === 'ERROR')
        .map(line => line.message.split('\n')[0])
      assert.deepEqual(errors, [expected])
      assert.ok(!lines.join('\n').includes('ZEBRAFINCH'))
      assert.ok(!lines.join('\n').includes('name@example.com'))
    } finally {
      broken.close()
    }
  }
})
