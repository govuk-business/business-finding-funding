import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

// Writing to the logs.
//
// In production, each line is a JSON object in the Elastic Common Schema, the
// same shape as the funding data API's, so a log service can search both by
// field. Locally, lines are plain text, as console.log writes them, and the
// request log is left out to keep the terminal readable. The format is set
// from LOG_FORMAT when the app starts: see server/config.ts and server.ts.
//
// Every line written while a request is being handled carries that request's
// identifier, so the lines for one request can be found together, and matched
// to the funding data API's lines for the calls it made.
//
// Nothing a visitor typed is ever logged: see server/utils/loggable.ts.

export type LogFormat = 'json' | 'text'
type Level = 'INFO' | 'WARN' | 'ERROR'

// Values for one line, by their name in the Elastic Common Schema, such as
// "url.path".
export type Fields = Record<string, string | number | undefined>

let format: LogFormat = 'text'

export function setLogFormat(value: LogFormat): void {
  format = value
}

const requestContext = new AsyncLocalStorage<{ requestId: string }>()

// The identifier of the request being handled, if there is one.
export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId
}

// Runs something as part of the request with this identifier.
export function withRequestId<T>(requestId: string, run: () => T): T {
  return requestContext.run({ requestId }, run)
}

export const log = {
  info: (message: string, fields?: Fields) => {
    write('INFO', message, fields)
  },
  warn: (message: string, fields?: Fields) => {
    write('WARN', message, fields)
  },
  error: (message: string, fields?: Fields) => {
    write('ERROR', message, fields)
  },
}

function write(level: Level, message: string, fields: Fields = {}): void {
  // Looked up each time, because the tests replace these to read the logs.
  // eslint-disable-next-line no-console
  const print = { ERROR: console.error, WARN: console.warn, INFO: console.log }[level]
  if (format === 'text') {
    print(message)
    return
  }

  const line: Record<string, unknown> = {
    '@timestamp': new Date().toISOString(),
    log: { level },
    service: { name: 'business-finding-funding' },
    message,
  }
  const all: Fields = { 'http.request.id': currentRequestId(), ...fields, 'ecs.version': '8.11' }
  for (const [name, value] of Object.entries(all)) {
    if (value !== undefined) place(line, name.split('.'), value)
  }
  print(JSON.stringify(line))
}

// Puts a value at a dotted name, so "url.path" becomes { url: { path } }, as
// the API writes it.
function place(into: Record<string, unknown>, [first, ...rest]: string[], value: unknown): void {
  // The line is built up in place, one name at a time.
  if (rest.length === 0) {
    // eslint-disable-next-line no-param-reassign
    into[first] = value
    return
  }
  // eslint-disable-next-line no-param-reassign
  const inner = (into[first] ??= {}) as Record<string, unknown>
  place(inner, rest, value)
}

// Asked for often by the platform, so only logged when they fail.
const HEALTH_CHECKS = ['/health', '/ping']

// Letters, numbers, dots, hyphens and underscores only, so a visitor cannot
// add anything else to the logs through the header.
const PLAIN_ID = /^[A-Za-z0-9._-]{1,128}$/

// Logs one line for each request: its identifier, method, page, status and
// how long it took. Runs first, so every request is logged, including those
// refused by the password page.
//
// The page is logged as its route, such as /saved-results/:token, never the
// address as sent, because an address can hold a token or something a
// visitor typed. For the same reason the query string is never logged. A
// request that ended before reaching a page is logged as "(no page)": an
// address that matches no page, but also a redirect from the password page or
// from a page that needs answers first, and a form too large to read. Only the
// route is used, not req.baseUrl, which holds the address as sent: every
// router is mounted at "/", and a router must never be mounted at an address
// with a parameter in it. Nor is the visitor's IP address logged, as it is
// personal data: Heroku's router logs it, and its request_id matches ours.
//
// A request the visitor gave up on, or that the platform cut off, has no
// status, so it is logged as "aborted" without one.
//
// Files under /assets, /health and /ping are only logged when they fail. In
// the text format, used locally, requests are not logged at all.
//
// The identifier comes from the X-Request-Id header, which Heroku's router
// sends, or is made up. It is sent back in the same header, and passed to the
// funding data API.
export function requestLog(req: Request, res: Response, next: NextFunction): void {
  const header = req.get('X-Request-Id')
  const requestId = header !== undefined && PLAIN_ID.test(header) ? header : crypto.randomUUID()
  const started = process.hrtime.bigint()
  res.set('X-Request-Id', requestId)

  let logged = false
  const logRequest = (): void => {
    if (logged || format !== 'json') return
    logged = true
    const finished = res.writableFinished
    const status = res.statusCode
    // The address as sent, without its query string. Not req.path, which is
    // shortened while a file under /assets is being sent.
    const address = req.originalUrl.split('?')[0]
    if (finished && status < 400 && (address.startsWith('/assets/') || HEALTH_CHECKS.includes(address))) return

    const route = req.route?.path
    const page = typeof route === 'string' ? route : '(no page)'
    const duration = Number(process.hrtime.bigint() - started)
    const outcome = finished ? `${status}` : 'aborted'
    withRequestId(requestId, () => {
      log.info(`${req.method} ${page} ${outcome} in ${Math.round(duration / 1e6)} ms`, {
        'http.request.method': req.method,
        'url.path': page,
        'http.response.status_code': finished ? status : undefined,
        'event.outcome': finished ? undefined : 'unknown',
        'event.duration': duration,
      })
    })
  }
  res.on('finish', logRequest)
  res.on('close', logRequest)

  withRequestId(requestId, next)
}
