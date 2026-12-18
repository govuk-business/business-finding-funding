import crypto from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { log, logFormat, withRequestId } from '../../logger'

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
function requestLog(req: Request, res: Response, next: NextFunction): void {
  const header = req.get('X-Request-Id')
  const requestId = header !== undefined && PLAIN_ID.test(header) ? header : crypto.randomUUID()
  const started = process.hrtime.bigint()
  res.set('X-Request-Id', requestId)

  let logged = false
  const logRequest = (): void => {
    if (logged || logFormat() !== 'json') return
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

export default function setUpRequestLog(): RequestHandler {
  return requestLog
}
