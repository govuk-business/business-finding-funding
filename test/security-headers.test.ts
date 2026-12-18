import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import MadeUpInterpreter from '../server/data/interpreter/madeUp'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

let server: TestServer

before(async () => {
  server = await startServer({}, { interpreter: new MadeUpInterpreter() })
})

after(() => {
  server.close()
})

// The nonce the content security policy allows scripts with.
function policyNonce(res: Response): string {
  const policy = res.headers.get('content-security-policy') ?? ''
  const nonce = /script-src 'self' 'nonce-([0-9a-f]{32})'/.exec(policy)?.[1]
  assert.ok(nonce, `no script nonce in: ${policy}`)
  return nonce
}

// What the policy blocks in a page or template, apart from scripts and style
// elements without the nonce: style attributes and event handlers such as
// onclick, however they are written.
const STYLE_ATTRIBUTE = /\sstyle\s*=/i
const EVENT_HANDLER = /\son[a-z]+\s*=/i

// Checks that every script and style element on the page has the response's
// nonce, and that the page has nothing else the policy would block.
async function assertOnlyAllowedScripts(res: Response, page: string): Promise<void> {
  const nonce = policyNonce(res)
  const body = await res.text()
  const scripts = body.match(/<(script|style)\b[^>]*>/gi) ?? []

  assert.ok(scripts.length >= 2, `${page}: expected the GOV.UK Frontend scripts`)
  for (const script of scripts) {
    assert.match(
      script,
      new RegExp(`\\snonce\\s*=\\s*["']?${nonce}["']?[\\s>]`, 'i'),
      `${page}: ${script} has no nonce`,
    )
  }
  assert.doesNotMatch(body, STYLE_ATTRIBUTE, `${page} has a style attribute`)
  assert.doesNotMatch(body, EVENT_HANDLER, `${page} has an event handler attribute`)
}

// Every template in server/views/, including those for error pages and pages the
// tests do not reach, so a new one cannot add something the policy blocks.
function templates(dir = path.join(__dirname, '..', 'server', 'views')): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return templates(file)
    return file.endsWith('.njk') ? [file] : []
  })
}

test("pages send a content security policy that only allows the website's own files", async () => {
  const res = await fetch(`${server.baseUrl}/`)
  const policy = res.headers.get('content-security-policy') ?? ''

  for (const directive of [
    "default-src 'self'",
    "font-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "script-src-attr 'none'",
  ]) {
    assert.ok(policy.includes(directive), `missing ${directive} in: ${policy}`)
  }
  assert.match(policy, /script-src 'self' 'nonce-[0-9a-f]{32}'/)
  assert.match(policy, /style-src 'self' 'nonce-[0-9a-f]{32}'/)
})

test('each response has its own nonce', async () => {
  const first = policyNonce(await fetch(`${server.baseUrl}/`))
  const second = policyNonce(await fetch(`${server.baseUrl}/`))
  assert.notEqual(first, second)
})

test('pages cannot be shown in a frame, and send the other security headers', async () => {
  const res = await fetch(`${server.baseUrl}/`)

  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp')
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(res.headers.get('x-powered-by'), null)
})

test('locally, browsers are not told to use only HTTPS, because there is none', async () => {
  const res = await fetch(`${server.baseUrl}/`)

  assert.equal(res.headers.get('strict-transport-security'), null)
  assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/)
})

test('in production, browsers are told to use only HTTPS', async () => {
  const production = await startServer({ production: true, sitePassword: 'test-password' })

  try {
    const res = await fetch(`${production.baseUrl}/password`, { headers: { 'X-Forwarded-Proto': 'https' } })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('strict-transport-security') ?? '', /^max-age=\d+; includeSubDomains$/)
    assert.match(res.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/)
  } finally {
    production.close()
  }
})

test('every script on the pages has the nonce, and nothing else would be blocked', async () => {
  const b = new Browser(server.baseUrl)

  for (const [page, status] of [
    ['/', 200],
    ['/describe', 200],
    ['/business-name', 200],
    ['/does-not-exist', 404],
  ] as const) {
    const res = await b.get(page)
    assert.equal(res.status, status, page)
    await assertOnlyAllowedScripts(res, page)
  }

  await answerEverything(b)
  for (const page of ['/check-answers', '/results', '/shortlist', '/save-results']) {
    const res = await b.get(page)
    assert.equal(res.status, 200, page)
    await assertOnlyAllowedScripts(res, page)
  }
})

test('every template gives its scripts and style elements the nonce, and has nothing else the policy blocks', () => {
  const files = templates()
  assert.ok(files.length > 20, 'expected the templates in server/views/')

  for (const file of files) {
    const name = path.relative(path.join(__dirname, '..'), file)
    const source = fs.readFileSync(file, 'utf8')
    for (const tag of source.match(/<(script|style)\b[^>]*>/gi) ?? []) {
      assert.match(tag, /\snonce="\{\{ cspNonce \}\}"/, `${name}: ${tag} has no nonce`)
    }
    assert.doesNotMatch(source, STYLE_ATTRIBUTE, `${name} has a style attribute`)
    assert.doesNotMatch(source, EVENT_HANDLER, `${name} has an event handler attribute`)
  }
})

test('the error pages and the choice of how to start have the nonce', async () => {
  const choice = await startServer({ startChoice: true }, { interpreter: new MadeUpInterpreter() })

  try {
    const b = new Browser(choice.baseUrl)
    const res = await b.get('/how-to-start')
    assert.equal(res.status, 200)
    await assertOnlyAllowedScripts(res, '/how-to-start')

    // An address that cannot be read shows the "Sorry, there is a problem" page.
    const error = await b.get('/saved-results/%E0%A4%A')
    assert.equal(error.status, 400)
    await assertOnlyAllowedScripts(error, 'the error page')
  } finally {
    choice.close()
  }
})

test('in production, /robots.txt is answered over plain HTTP and without the password, as in the Funding admin', async () => {
  const production = await startServer({ production: true })

  try {
    const res = await fetch(`${production.baseUrl}/robots.txt`, {
      headers: { 'X-Forwarded-Proto': 'http' },
      redirect: 'manual',
    })
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'User-agent: *\nDisallow: /\n')
  } finally {
    production.close()
  }
})

test('the script that reloads a page with answers on it has the nonce', async () => {
  const b = new Browser(server.baseUrl)
  await answerEverything(b)

  const res = await b.get('/results')
  const nonce = policyNonce(res)
  assert.match(await res.text(), new RegExp(`<script nonce="${nonce}">\\s*window\\.addEventListener\\('pageshow'`))
})

test("the password page's scripts have the nonce", async () => {
  const protectedSite = await startServer({ sitePassword: 'test-password' })

  try {
    await assertOnlyAllowedScripts(await fetch(`${protectedSite.baseUrl}/password`), '/password')
  } finally {
    protectedSite.close()
  }
})
