import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import express from 'express'
import { loadFunding, type FundingData } from '../server/data/funding/schemes'
import { FundingApi } from '../server/data/funding/source'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

// Stands in for the funding data API (govuk-business/bus-finding-funding-api),
// answering /v1/schemes as it does. When it is given a token, it refuses
// requests that do not send it, as the API does.
async function startFakeApi(funding: FundingData = loadFunding(), token?: string): Promise<TestServer> {
  const app = express()
  app.get('/v1/schemes', (req, res) => {
    if (token && req.get('authorization') !== `Bearer ${token}`) {
      res
        .status(401)
        .type('application/problem+json')
        .json({ type: 'about:blank', title: 'Token required', status: 401 })
      return
    }
    res.json({ example: funding.example, count: funding.schemes.length, schemes: funding.schemes })
  })

  const server = app.listen(0)
  await new Promise(resolve => {
    server.once('listening', resolve)
  })
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port}`, close: () => server.close() }
}

let api: TestServer

before(async () => {
  api = await startFakeApi()
})

after(() => {
  api.close()
})

test('Find funding shows schemes read from the API', async () => {
  const site: TestServer = await startServer({}, { funding: new FundingApi(api.baseUrl) })

  try {
    const b = new Browser(site.baseUrl)
    await answerEverything(b)
    const results = await (await b.get('/results')).text()

    assert.match(results, /Example Manchester Energy Grant/)
    assert.match(results, /They are not real funding/)
  } finally {
    site.close()
  }
})

test('Find funding keeps the schemes for a few minutes, and uses the last copy if the API cannot be read', async () => {
  let now = Date.parse('2026-10-12T09:00:00Z')
  let calls = 0
  let failing = false
  const fetchFn = (async (url: string) => {
    calls += 1
    if (failing) throw new Error('connection refused')
    return fetch(url)
  }) as unknown as typeof fetch
  const source = new FundingApi(api.baseUrl, undefined, fetchFn, () => now)

  const first = await source.get()
  await source.get()
  assert.equal(calls, 1)

  now += 5 * 60 * 1000
  failing = true
  assert.deepEqual(await source.get(), first)
  assert.equal(calls, 2)

  await assert.rejects(new FundingApi(api.baseUrl, undefined, fetchFn).get(), /connection refused/)
})

test('Find funding checks the schemes it reads from the API', async () => {
  const bad = await startFakeApi({ example: true, schemes: [{ ...loadFunding().schemes[0], checkedOn: 'last week' }] })

  try {
    await assert.rejects(
      new FundingApi(bad.baseUrl).get(),
      /Problems with the funding data API:\n.*checkedOn must be a date/,
    )
    await assert.rejects(new FundingApi(`${bad.baseUrl}/nowhere`).get(), /The funding data API returned 404/)
  } finally {
    bad.close()
  }
})

// A made-up token.
const TOKEN = 'a-made-up-token-for-the-tests-0001'

test('Find funding sends its token to the API, and only when it has one', async () => {
  const sent: Array<string | null> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('authorization'))
    return fetch(url, init)
  }) as unknown as typeof fetch
  const protectedApi = await startFakeApi(loadFunding(), TOKEN)

  try {
    assert.equal(
      (await new FundingApi(protectedApi.baseUrl, TOKEN, fetchFn).get()).schemes.length,
      loadFunding().schemes.length,
    )
    await new FundingApi(api.baseUrl, undefined, fetchFn).get()

    assert.deepEqual(sent, [`Bearer ${TOKEN}`, null])
  } finally {
    protectedApi.close()
  }
})

test('if the API refuses the token, Find funding says so without writing the token to the logs', async t => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (message: string) => {
    warnings.push(message)
  })
  const protectedApi = await startFakeApi(loadFunding(), TOKEN)
  const wrong = 'a-made-up-token-for-the-tests-0002'

  try {
    const refused = /The funding data API returned 401\. Check that FUNDING_API_TOKEN is set to a token the API accepts/

    await assert.rejects(new FundingApi(protectedApi.baseUrl).get(), refused)
    await assert.rejects(
      new FundingApi(protectedApi.baseUrl, wrong).get(),
      (err: Error) => refused.test(err.message) && !err.message.includes(wrong),
    )

    // The last copy is used if the token stops working, for example while
    // it is being replaced.
    let token = TOKEN
    let now = Date.parse('2026-12-04T09:00:00Z')
    const fetchFn = (async (url: string, init: RequestInit) =>
      fetch(url, { ...init, headers: { Authorization: `Bearer ${token}` } })) as unknown as typeof fetch
    const source = new FundingApi(protectedApi.baseUrl, TOKEN, fetchFn, () => now)
    const first = await source.get()

    token = wrong
    now += 5 * 60 * 1000
    assert.deepEqual(await source.get(), first)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], refused)
    assert.doesNotMatch(warnings[0], /a-made-up-token/)
  } finally {
    protectedApi.close()
  }
})
