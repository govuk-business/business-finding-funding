import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import createApp from '../server/app'
import type { Services } from '../server/services'
import { FakeCompaniesHouse } from '../server/data/companiesHouse'
import type { Config } from '../server/config'
import { fileFunding } from '../server/data/funding/source'
import { FakeNotify } from '../server/data/notify'
import { FakePostcodes } from '../server/data/postcodes'
import { MemoryAccessLinks } from '../server/data/accessLinks'
import { MemoryStore } from '../server/data/sessionStore'

export interface TestServer {
  baseUrl: string
  close: () => void
}

// Uses made-up Companies House and postcode data, and a fake Notify, so
// tests never call the real services, the example funding schemes, and
// keeps answers in memory.
export async function startServer(config: Partial<Config> = {}, services: Partial<Services> = {}): Promise<TestServer> {
  const app = createApp(
    {
      port: 0,
      buildNumber: 'test',
      gitRef: 'test-git-ref',
      branchName: 'test',
      production: false,
      sessionSecret: 'test-session-secret',
      describeMaxQuestions: 3,
      describeMaxCallsPerHour: 300,
      startChoice: false,
      logFormat: 'text',
      ...config,
    },
    {
      companiesHouse: new FakeCompaniesHouse(),
      postcodes: new FakePostcodes(),
      funding: fileFunding(),
      notify: new FakeNotify(),
      sessions: new MemoryStore(),
      accessLinks: new MemoryAccessLinks(),
      ...services,
    },
  )
  const server = app.listen(0)
  await new Promise(resolve => {
    server.once('listening', resolve)
  })
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => server.close(),
  }
}

// Makes requests like a browser would, keeping cookies between them.
export class Browser {
  private readonly cookies = new Map<string, string>()

  constructor(private readonly baseUrl: string) {}

  cookie(name: string): string | undefined {
    return this.cookies.get(name)
  }

  // The Cookie header this browser sends, for a request made without it.
  cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  get(path: string): Promise<Response> {
    return this.request(path)
  }

  post(path: string, form: Record<string, string> | URLSearchParams = {}): Promise<Response> {
    return this.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
    })
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Cookie: this.cookieHeader() },
      redirect: 'manual',
    })

    for (const header of res.headers.getSetCookie()) {
      const [name, ...value] = header.split(';')[0].split('=')
      this.cookies.set(name, value.join('='))
    }
    return res
  }
}

// Submits the page for a follow-up question as a browser would. The form
// has a hidden field saying which question the page showed.
export async function submitReply(b: Browser, form: Record<string, string>): Promise<Response> {
  const page = await (await b.get('/describe/question')).text()
  const asked = / name="asked" value="([^"]*)"/.exec(page)?.[1]
  return b.post('/describe/question', { ...(asked !== undefined && { asked }), ...form })
}

// Answers every question for EXAMPLE BAKERY LIMITED in Manchester.
export async function answerEverything(b: Browser, matchFunding = 'yes'): Promise<void> {
  for (const [path, form] of [
    ['/business-name', 'companyName=example'],
    ['/select-business', 'companyNumber=00000001'],
    ['/confirm-business', ''],
    ['/registered-address', 'useRegisteredAddress=yes'],
    ['/confirm-area', ''],
    ['/sector', 'sectors=manufacturing'],
    ['/purpose', 'purposes=equipment&purposes=energy'],
    ['/amount', 'amounts=10k-to-25k'],
    ['/timeframe', 'timeframe=1-to-3-months'],
    ['/match-funding', `matchFunding=${matchFunding}`],
    ...(matchFunding === 'yes' ? [] : [['/equity', 'equity=yes']]),
  ]) {
    const res = await b.post(path, new URLSearchParams(form))
    assert.equal(res.status, 302, path)
  }
}

// What a test reads from one value written to the logs: an error with its
// stack and fields, text as it is, and anything else as JSON.
export function logText(arg: unknown): string {
  if (arg instanceof Error) return `${arg.stack} ${JSON.stringify(arg)}`
  if (typeof arg === 'string') return arg
  return JSON.stringify(arg)
}
