import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createClient } from '@redis/client'
import { ACCESS_HOURS, MemoryAccessLinks, redisAccessLinks, type AccessLinks } from '../server/data/accessLinks'
import { FakeNotify } from '../server/data/notify'
import { formatDateAndTime } from '../server/routes/journey/format'
import { answerEverything, Browser, startServer, type TestServer } from './helpers'

const HOUR_MS = 60 * 60 * 1000
const PASSWORD = 'test-password'
const NEW_LINK = { label: 'Session 3', days: '1', uses: '1' }

let now: number
let links: MemoryAccessLinks
let notify: FakeNotify
let server: TestServer

beforeEach(async () => {
  server?.close()
  now = Date.now()
  links = new MemoryAccessLinks(() => now)
  notify = new FakeNotify()
  server = await startServer({ sitePassword: PASSWORD }, { accessLinks: links, notify })
})

after(() => {
  server.close()
})

async function team(): Promise<Browser> {
  const b = new Browser(server.baseUrl)
  assert.equal((await b.post('/password', { password: PASSWORD, returnUrl: '/' })).status, 302)
  return b
}

// Creates a link on the team's page, and returns its path.
async function linkFrom(b: Browser, form: Record<string, string> = {}): Promise<string> {
  const res = await b.post('/access-links', { ...NEW_LINK, ...form })
  assert.equal(res.status, 200)
  const address = /http:\/\/127\.0\.0\.1:\d+(\/access\/[\w-]{43})</.exec(await res.text())?.[1]
  assert.ok(address)
  return address
}

async function participant(link: string): Promise<Browser> {
  const b = new Browser(server.baseUrl)
  const res = await b.post(link)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/')
  return b
}

test('someone with a link can use the site without the password', async () => {
  const link = await linkFrom(await team())
  const b = new Browser(server.baseUrl)

  const opened = await b.get(link)
  assert.equal(opened.status, 200)
  assert.equal(opened.headers.get('cache-control'), 'no-store')
  assert.match(await opened.text(), /you can use it for 2 hours/)
  assert.equal((await b.get('/')).headers.get('location'), '/password?returnUrl=%2F')

  const started = await b.post(link)
  assert.equal(started.headers.get('location'), '/')
  assert.match(started.headers.get('set-cookie') ?? '', /access=[\w-]{43}; Max-Age=\d+; .*HttpOnly; SameSite=Lax/)
  assert.equal((await b.get('/')).status, 200)
  await answerEverything(b)
  assert.equal((await b.get('/results')).status, 200)
})

test('in production, the cookie is only sent over HTTPS', async () => {
  const live = await startServer({ production: true, sitePassword: PASSWORD }, { accessLinks: links })
  try {
    const code = await links.create({ label: 'a', days: 1, uses: 1 })
    const res = await fetch(`${live.baseUrl}/access/${code}`, {
      method: 'POST',
      headers: { 'X-Forwarded-Proto': 'https' },
      redirect: 'manual',
    })
    assert.match(res.headers.getSetCookie().find(cookie => cookie.startsWith('access=')) ?? '', /; Secure/)
  } finally {
    live.close()
  }
})

test('opening a link does not use it, but pressing Start does', async () => {
  const link = await linkFrom(await team())
  for (let i = 0; i < 5; i += 1) assert.equal((await new Browser(server.baseUrl).get(link)).status, 200)

  const first = await participant(link)

  const second = new Browser(server.baseUrl)
  for (const res of [await second.get(link), await second.post(link)]) {
    assert.equal(res.status, 404)
    assert.match(await res.text(), /This link no longer works/)
  }
  assert.equal(second.cookie('access'), undefined)

  // The first person can open it again while their access lasts.
  assert.equal((await first.get(link)).headers.get('location'), '/')
  assert.equal((await first.post(link)).headers.get('location'), '/')
})

test('a link stops working when it expires, but access already given lasts its full time', async () => {
  const link = await linkFrom(await team(), { uses: '2' })
  now += 24 * HOUR_MS - 1
  const b = await participant(link)

  now += 1
  assert.equal((await new Browser(server.baseUrl).get(link)).status, 404)
  assert.equal((await new Browser(server.baseUrl).post(link)).status, 404)
  assert.equal((await b.get('/')).status, 200)
})

test('access ends after 2 hours, and the page says so', async () => {
  const b = await participant(await linkFrom(await team()))

  now += ACCESS_HOURS * HOUR_MS - 1
  assert.equal((await b.get('/')).status, 200)

  now += 1
  const res = await b.get('/')
  assert.equal(res.status, 403)
  assert.match(await res.text(), /Your access has ended/)
  assert.equal((await b.post('/business-name', { companyName: 'example' })).status, 403)
})

test('switching off a link ends the access of whoever used it, straight away', async () => {
  const b = await team()
  const link = await linkFrom(b, { uses: '5' })
  const other = await participant(await linkFrom(b, { label: 'Another' }))
  const person = await participant(link)
  const [{ id }] = (await links.list()).filter(({ label }) => label === 'Session 3')

  const res = await b.post('/access-links/switch-off', { id })

  assert.equal(res.headers.get('location'), '/access-links')
  assert.equal((await person.get('/')).status, 403)
  assert.equal((await new Browser(server.baseUrl).post(link)).status, 404)
  assert.equal((await other.get('/')).status, 200)
  assert.doesNotMatch(await (await b.get('/access-links')).text(), /Session 3<\/th>/)
})

test('a made-up cookie or code does not work', async () => {
  const b = new Browser(server.baseUrl)
  assert.equal((await b.get('/access/not-a-code')).status, 404)
  assert.equal((await b.post('/access/not-a-code')).status, 404)

  const res = await fetch(`${server.baseUrl}/`, { headers: { Cookie: 'access=made-up' }, redirect: 'manual' })
  assert.equal(res.status, 403)
})

test("only the team can see or use the team's page", async () => {
  const b = await team()
  const person = await participant(await linkFrom(b, { uses: '2' }))
  const [{ id }] = await links.list()

  assert.match(await (await b.get('/')).text(), /href="\/access-links"/)
  assert.doesNotMatch(await (await person.get('/')).text(), /access-links/)
  for (const res of [
    await person.get('/access-links'),
    await person.get('/Access-Links/'),
    await person.post('/access-links', NEW_LINK),
    await person.post('/access-links/switch-off', { id }),
  ]) {
    assert.equal(res.status, 404)
  }
  assert.equal((await links.list()).length, 1)

  const stranger = new Browser(server.baseUrl)
  assert.match((await stranger.post('/access-links', NEW_LINK)).headers.get('location') ?? '', /^\/password/)
  assert.equal((await links.list()).length, 1)
})

test('the link is shown once, and only its fingerprint is kept', async () => {
  const b = await team()
  const code = (await linkFrom(b)).split('/')[2]

  const page = await (await b.get('/access-links')).text()
  assert.match(page, /Session 3/)
  assert.match(page, /0 of 1/)
  assert.ok(!page.includes(code))
  assert.ok(!JSON.stringify(await links.list()).includes(code))
})

test('the form says what is wrong, and creates nothing', async () => {
  const b = await team()
  for (const [form, message] of [
    [{ label: ' ' }, /Enter a label/],
    [{ label: 'x'.repeat(51) }, /Label must be 50 characters or less/],
    [{ days: '30' }, /Select how long the link works for/],
    [{ uses: '0' }, /Number of sign-ins must be between 1 and 50/],
    [{ uses: '51' }, /Number of sign-ins must be between 1 and 50/],
    [{ uses: 'two' }, /Number of sign-ins must be between 1 and 50/],
  ] as Array<[Record<string, string>, RegExp]>) {
    const res = await b.post('/access-links', { ...NEW_LINK, ...form })
    assert.equal(res.status, 400)
    const page = await res.text()
    assert.match(page, message)
    assert.match(page, /<title>Error: /)
  }
  assert.deepEqual(await links.list(), [])

  const escaped = await (await b.post('/access-links', { ...NEW_LINK, label: '<b>bold</b>' })).text()
  assert.doesNotMatch(escaped, /<b>bold/)
})

test('pressing Start removes the answers of the last person to use the browser', async () => {
  const b = await team()
  const person = await participant(await linkFrom(b))
  await answerEverything(person)
  assert.equal((await person.get('/results')).status, 200)
  now += ACCESS_HOURS * HOUR_MS

  assert.equal((await person.post(await linkFrom(b))).headers.get('location'), '/')
  assert.equal((await person.get('/results')).status, 302)
})

test("someone who opens another person's link while access lasts starts afresh", async () => {
  const b = await team()
  const person = await participant(await linkFrom(b))
  await answerEverything(person)
  const next = await linkFrom(b, { label: 'Session 4' })
  now += HOUR_MS

  assert.match(await (await person.get(next)).text(), /Take part in our research/)
  assert.equal((await person.post(next)).headers.get('location'), '/')

  assert.equal((await person.get('/results')).status, 302)
  now += ACCESS_HOURS * HOUR_MS - 1
  assert.equal((await person.get('/')).status, 200)
  assert.deepEqual(
    (await links.list()).map(link => link.used),
    [1, 1],
  )
})

test("pressing Start in the team's browser ends the team's sign-in there", async () => {
  const b = await team()
  const link = await linkFrom(b)
  assert.equal((await b.post(link)).status, 302)

  assert.equal(b.cookie('site-password'), '')
  assert.equal((await b.get('/')).status, 200)
  assert.equal((await b.get('/access-links')).status, 404)
})

test('only a link itself is open without the password', async () => {
  const link = await linkFrom(await team())
  const get = (path: string): Promise<Response> => new Browser(server.baseUrl).get(path)

  assert.equal((await get(link.replace('/access/', '/ACCESS/'))).status, 200)
  assert.equal((await get(`${link}/`)).status, 200)
  assert.equal((await get('/password/')).status, 200)
  for (const path of [
    '/access',
    '/access/',
    '/access/a/b',
    '/access/%2e%2e/results',
    '/access-links',
    '/ACCESS-LINKS/',
  ]) {
    assert.match((await get(path)).headers.get('location') ?? '', /^\/password\?/, path)
  }
})

test('the emailed results link lasts only as long as the access', async () => {
  const person = await participant(await linkFrom(await team()))
  await answerEverything(person)
  const ends = formatDateAndTime(new Date(now + ACCESS_HOURS * HOUR_MS))

  assert.ok((await (await person.get('/save-results')).text()).includes(`ends on ${ends}`))
  const sent = await person.post('/save-results', { email: 'someone@example.com' })
  assert.ok((await sent.text()).includes(`until ${ends}`))
  assert.equal(notify.sent[0].personalisation.expiry_date, ends)
  assert.doesNotMatch(await (await person.get('/saved-results/not-a-link')).text(), /30 days/)
})

test('signing in with the password ends the use of a link in that browser', async () => {
  const b = await participant(await linkFrom(await team()))
  await b.post('/password', { password: PASSWORD, returnUrl: '/' })

  assert.equal(b.cookie('access'), '')
  assert.equal((await b.get('/access-links')).status, 200)
})

test('attempts at the password are limited, even with the right one', async () => {
  const b = new Browser(server.baseUrl)
  for (let i = 0; i < 20; i += 1) assert.equal((await b.post('/password', { password: `wrong-${i}` })).status, 401)

  const res = await b.post('/password', { password: PASSWORD })
  assert.equal(res.status, 429)
  assert.match(await res.text(), /Too many attempts. Try again in 15 minutes/)
  assert.equal(b.cookie('site-password'), undefined)
})

test('without REDIS_URL in production, the pages for links fail and the rest works', async () => {
  const live = await startServer(
    { production: true, sitePassword: PASSWORD },
    { accessLinks: undefined, sessions: undefined },
  )
  const { error } = console
  console.error = () => {}
  try {
    const headers = { 'X-Forwarded-Proto': 'https' }
    assert.equal((await fetch(`${live.baseUrl}/access/code`, { headers })).status, 500)
    const res = await fetch(`${live.baseUrl}/`, { headers: { ...headers, Cookie: 'access=code' } })
    assert.equal(res.status, 403)
  } finally {
    console.error = error
    live.close()
  }
})

test("a date and time are shown in the UK's time", () => {
  assert.equal(formatDateAndTime(new Date('2026-07-23T14:15:00Z')), '23 July 2026 at 3:15pm')
  assert.equal(formatDateAndTime(new Date('2027-01-11T09:05:00Z')), '11 January 2027 at 9:05am')
})

// As in session.test.ts, these use a real Redis when TEST_REDIS_URL is set.
const REDIS_URL = process.env.TEST_REDIS_URL
const skip = REDIS_URL ? false : 'TEST_REDIS_URL is not set'
const prefix = `test-access-${process.pid}:`

let redis: AccessLinks & { close: () => Promise<void> }
let inspect: ReturnType<typeof createClient>

before(async () => {
  if (!REDIS_URL) return
  redis = redisAccessLinks(REDIS_URL, { keyPrefix: prefix })
  inspect = createClient({ url: REDIS_URL })
  await inspect.connect()
})

after(async () => {
  if (!REDIS_URL) return
  const keys = await inspect.keys(`${prefix}*`)
  if (keys.length > 0) await inspect.del(keys)
  await inspect.close()
  await redis.close()
})

test('Redis keeps a link until nobody could be signed in with it, and never the code', { skip }, async () => {
  const code = await redis.create({ label: 'Session 1', days: 1, uses: 2 })
  const [link] = await redis.list()

  assert.deepEqual({ label: link.label, uses: link.uses, used: link.used }, { label: 'Session 1', uses: 2, used: 0 })
  const seconds = await inspect.ttl(`${prefix}link:${link.id}`)
  assert.ok(seconds > 26 * 3600 && seconds <= 26 * 3600 + 300, `${seconds}`)

  const token = await redis.signIn(code)
  assert.ok(token)
  const ends = (await redis.access(token))?.ends
  assert.ok(ends && Math.abs(ends.getTime() - Date.now() - ACCESS_HOURS * HOUR_MS) < 60_000)
  assert.equal((await redis.list())[0].used, 1)

  const kept = await inspect.keys(`${prefix}*`)
  assert.equal(kept.length, 3)
  assert.ok(!kept.join().includes(code) && !kept.join().includes(token))

  await redis.switchOff(link.id)
  assert.equal(await redis.access(token), undefined)
  assert.equal(await redis.signIn(code), undefined)
  assert.deepEqual(await redis.list(), [])
})

test('Redis lets no more people sign in than the link allows, even all at once', { skip }, async () => {
  const code = await redis.create({ label: 'Session 2', days: 1, uses: 3 })

  const tokens = await Promise.all(Array.from({ length: 20 }, () => redis.signIn(code)))

  assert.equal(tokens.filter(Boolean).length, 3)
  assert.equal(await redis.usable(code), false)
  await redis.switchOff((await redis.list())[0].id)
})

test('Redis does not let an expired link be used, and forgets one it has deleted', { skip }, async () => {
  const code = await redis.create({ label: 'Session 4', days: 1, uses: 1 })
  const [{ id }] = await redis.list()

  await inspect.hSet(`${prefix}link:${id}`, 'expires', Date.now() - 1)
  assert.equal(await redis.usable(code), false)
  assert.equal(await redis.signIn(code), undefined)

  await inspect.del(`${prefix}link:${id}`)
  assert.deepEqual(await redis.list(), [])
  assert.equal(await inspect.exists(`${prefix}links`), 0)
})
