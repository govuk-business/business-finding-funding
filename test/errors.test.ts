import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Browser, startServer, type TestServer } from './helpers'

// What the visitor typed must never be written to the logs, including when
// a request cannot be read or something goes wrong.

// A word that appears nowhere else, so it can be looked for in the logs.
const TYPED = 'ZEBRAFINCH'

let server: TestServer

before(async () => {
  server = await startServer()
})

after(() => {
  server.close()
})

// Runs something with everything written to the logs captured.
async function logged(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = []
  const original = { log: console.log, warn: console.warn, error: console.error }
  const capture = (...args: unknown[]): void => {
    lines.push(
      args
        .map(arg =>
          arg instanceof Error
            ? `${arg.stack} ${JSON.stringify(arg)}`
            : typeof arg === 'string'
              ? arg
              : JSON.stringify(arg),
        )
        .join(' '),
    )
  }

  Object.assign(console, { log: capture, warn: capture, error: capture })
  try {
    await run()
  } finally {
    Object.assign(console, original)
  }
  return lines
}

function post(path: string, body: string): Promise<Response> {
  return fetch(`${server.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  })
}

test('a form with too many fields is refused, and what it held is not logged', async () => {
  // The form reader's error for this holds the whole request.
  const fields = Array.from({ length: 2000 }, (_, i) => `field${i}=${TYPED}`).join('&')
  let res: Response | undefined

  const lines = await logged(async () => {
    res = await post('/business-name', `${fields}&companyName=${TYPED}`)
  })

  assert.equal(res?.status, 413)
  assert.match(await res!.text(), /Sorry, there is a problem with the service/)
  assert.deepEqual(lines, ['A request could not be read: 413 parameters.too.many'])
})

test('a form that is far too large is refused with one short line in the logs', async () => {
  let res: Response | undefined

  const lines = await logged(async () => {
    res = await post('/business-name', `companyName=${TYPED}${'a'.repeat(200_000)}`)
  })

  assert.equal(res?.status, 413)
  assert.deepEqual(lines, ['A request could not be read: 413 entity.too.large'])
})

test('any other error is logged without its details', async () => {
  const broken = await startServer(
    {},
    {
      sessions: {
        get: async () => undefined,
        set: async () => {
          throw Object.assign(new Error('The answers could not be saved'), {
            body: `companyName=${TYPED}`,
            answers: { companySearch: TYPED },
          })
        },
        delete: async () => {},
        check: async () => {},
      },
    },
  )
  let res: Response | undefined

  try {
    const lines = await logged(async () => {
      res = await new Browser(broken.baseUrl).post('/business-name', { companyName: TYPED })
    })

    assert.equal(res?.status, 500)
    assert.equal(lines.length, 1)
    assert.match(lines[0], /^an unexpected Error\n\s+at /)
    assert.doesNotMatch(lines[0], new RegExp(TYPED))
  } finally {
    broken.close()
  }
})
