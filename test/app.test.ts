import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer, type TestServer } from './helpers'

const PASSWORD = 'test-password'

let server: TestServer
let cookie: string

function signIn(password: string, returnUrl = '/'): Promise<Response> {
  return fetch(`${server.baseUrl}/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password, returnUrl }),
    redirect: 'manual',
  })
}

before(async () => {
  server = await startServer({ sitePassword: PASSWORD })

  const res = await signIn(PASSWORD)
  const [signedIn] = (res.headers.get('set-cookie') ?? '').split(';')
  cookie = signedIn
})

after(() => {
  server.close()
})

test('pages redirect to the password page until signed in', async () => {
  const res = await fetch(`${server.baseUrl}/some/page?a=1`, { redirect: 'manual' })

  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/password?returnUrl=%2Fsome%2Fpage%3Fa%3D1')
})

test('password page renders', async () => {
  const res = await fetch(`${server.baseUrl}/password?returnUrl=%2Fhealth`)
  const body = await res.text()

  assert.equal(res.status, 200)
  assert.match(body, /<title>Enter the password – Find funding for your business – GOV.UK<\/title>/)
  assert.match(body, /name="returnUrl" value="\/health"/)
  assert.match(body, /type="password"/)
})

test('wrong password shows an error', async () => {
  const res = await signIn('wrong-password')
  const body = await res.text()

  assert.equal(res.status, 401)
  assert.equal(res.headers.get('set-cookie'), null)
  assert.match(body, /<title>Error: Enter the password/)
  assert.match(body, /The password is not correct/)
})

test('correct password sets a cookie and returns to the requested page', async () => {
  const res = await signIn(PASSWORD, '/some/page?a=1')
  const setCookie = res.headers.get('set-cookie') ?? ''

  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/some/page?a=1')
  assert.match(setCookie, /^site-password=[0-9a-f]{64};/)
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.doesNotMatch(setCookie, new RegExp(PASSWORD))
})

test('return address must be a page on this site', async () => {
  for (const returnUrl of ['https://example.com', '//example.com', '/\\example.com']) {
    const res = await signIn(PASSWORD, returnUrl)
    assert.equal(res.headers.get('location'), '/', returnUrl)
  }
})

test('an invalid cookie is not accepted', async () => {
  const res = await fetch(`${server.baseUrl}/`, { headers: { Cookie: 'site-password=not-valid' }, redirect: 'manual' })

  assert.equal(res.status, 302)
})

test('start page renders with the GOV.UK template once signed in', async () => {
  const res = await fetch(`${server.baseUrl}/`, { headers: { Cookie: cookie } })
  const body = await res.text()

  assert.equal(res.status, 200)
  assert.match(body, /<h1 class="govuk-heading-xl">Find funding for your business<\/h1>/)
  assert.match(body, /<title>Find funding for your business – GOV.UK<\/title>/)
  assert.match(body, /govuk-phase-banner/)
  assert.match(body, /Start now/)
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
})

test('health check is open, checks Redis and says which commit is running', async () => {
  const res = await fetch(`${server.baseUrl}/health`)
  const body = (await res.json()) as { status: string; components: unknown; build: unknown }

  assert.equal(res.status, 200)
  assert.equal(body.status, 'UP')
  assert.deepEqual(body.components, { redis: { status: 'UP' } })
  assert.deepEqual(body.build, { buildNumber: 'test', gitRef: 'test-git-ref' })
})

test('ping is open and says the app is running', async () => {
  const res = await fetch(`${server.baseUrl}/ping`)

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { status: 'UP' })
})

test('info is open and says what was deployed', async () => {
  const res = await fetch(`${server.baseUrl}/info`, { redirect: 'manual' })
  const body = (await res.json()) as {
    git: unknown
    build: { name: string; version: string }
    productId: string
    uptime: unknown
  }

  assert.equal(res.status, 200)
  assert.deepEqual(body.git, { branch: 'test' })
  assert.equal(body.build.name, 'business-finding-funding')
  assert.equal(body.build.version, 'test')
  assert.equal(body.productId, 'finding-funding')
  assert.equal(typeof body.uptime, 'number')
})

test('health checks work over plain HTTP in production, without being sent to HTTPS', async () => {
  const production = await startServer({ production: true, sitePassword: PASSWORD })
  try {
    for (const check of ['/health', '/ping', '/info']) {
      const res = await fetch(`${production.baseUrl}${check}`, { redirect: 'manual' })
      assert.equal(res.status, 200, check)
    }
    const health = (await (await fetch(`${production.baseUrl}/health`)).json()) as { components: unknown }
    assert.deepEqual(health.components, { redis: { status: 'UP' }, sitePassword: { status: 'UP' } })
    const page = await fetch(`${production.baseUrl}/`, { redirect: 'manual' })
    assert.equal(page.status, 301)
  } finally {
    production.close()
  }
})

test('GOV.UK Frontend assets are open', async () => {
  for (const asset of ['govuk-frontend.min.css', 'govuk-frontend.min.js', 'images/favicon.ico', 'manifest.json']) {
    const res = await fetch(`${server.baseUrl}/assets/${asset}`)
    assert.equal(res.status, 200, asset)
  }
})

test('robots.txt is open and blocks all crawlers', async () => {
  const res = await fetch(`${server.baseUrl}/robots.txt`)

  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'User-agent: *\nDisallow: /\n')
})

test('unknown pages return a 404 page once signed in', async () => {
  const res = await fetch(`${server.baseUrl}/does-not-exist`, { headers: { Cookie: cookie } })
  const body = await res.text()

  assert.equal(res.status, 404)
  assert.match(body, /<title>Page not found – Find funding for your business – GOV.UK<\/title>/)
})
