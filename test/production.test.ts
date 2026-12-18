import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer, type TestServer } from './helpers'

let server: TestServer

before(async () => {
  server = await startServer({ production: true })
})

after(() => {
  server.close()
})

test('plain HTTP requests are redirected to HTTPS', async () => {
  const res = await fetch(`${server.baseUrl}/some/page`, {
    headers: { 'X-Forwarded-Proto': 'http' },
    redirect: 'manual',
  })

  assert.equal(res.status, 301)
  assert.equal(res.headers.get('location'), `${server.baseUrl.replace('http:', 'https:')}/some/page`)
})

test('site is unavailable if SITE_PASSWORD is not set', async () => {
  const res = await fetch(`${server.baseUrl}/`, { headers: { 'X-Forwarded-Proto': 'https' } })

  assert.equal(res.status, 503)
  assert.match(await res.text(), /SITE_PASSWORD is not set/)
})

test('the health check fails if SITE_PASSWORD is not set, so a deploy without it is rolled back', async () => {
  const health = await fetch(`${server.baseUrl}/health`)
  const body = (await health.json()) as { status: string; components: Record<string, { status: string }> }

  assert.equal(health.status, 500)
  assert.equal(body.status, 'DOWN')
  assert.equal(body.components.sitePassword.status, 'DOWN')
  assert.equal((await fetch(`${server.baseUrl}/ping`)).status, 200)
})

test('journey pages show the error page if SESSION_SECRET is not set', async () => {
  const unconfigured = await startServer({ production: true, sitePassword: 'secret', sessionSecret: undefined })
  const headers = { 'X-Forwarded-Proto': 'https' }

  try {
    const signIn = await fetch(`${unconfigured.baseUrl}/password`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'secret', returnUrl: '/' }),
      redirect: 'manual',
    })
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]

    const journey = await fetch(`${unconfigured.baseUrl}/business-name`, { headers: { ...headers, Cookie: cookie } })
    assert.equal(journey.status, 500)
    assert.match(await journey.text(), /Sorry, there is a problem with the service/)

    const start = await fetch(`${unconfigured.baseUrl}/`, { headers: { ...headers, Cookie: cookie } })
    assert.equal(start.status, 200)
  } finally {
    unconfigured.close()
  }
})

test('journey pages show the error page if REDIS_URL is not set', async () => {
  const unconfigured = await startServer({ production: true, sitePassword: 'secret' }, { sessions: undefined })
  const headers = { 'X-Forwarded-Proto': 'https' }
  const logged: string[] = []
  const error = console.error
  console.error = (err: unknown) => {
    logged.push(String(err))
  }

  try {
    const signIn = await fetch(`${unconfigured.baseUrl}/password`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'secret', returnUrl: '/' }),
      redirect: 'manual',
    })
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]

    const journey = await fetch(`${unconfigured.baseUrl}/business-name`, { headers: { ...headers, Cookie: cookie } })
    assert.equal(journey.status, 500)
    assert.ok(logged.some(line => line.includes('REDIS_URL is not set')))

    assert.equal((await fetch(`${unconfigured.baseUrl}/health`, { headers })).status, 200)
  } finally {
    console.error = error
    unconfigured.close()
  }
})
