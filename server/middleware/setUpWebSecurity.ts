import crypto from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import express, { type Response, type Router } from 'express'
import helmet from 'helmet'

interface WebSecurityOptions {
  production: boolean
}

// The nonce for this response, as a content security policy source.
const nonce = (req: IncomingMessage, res: ServerResponse): string => `'nonce-${(res as Response).locals.cspNonce}'`

// Security headers, as in the Funding admin and other services built on the
// HMPPS TypeScript template.
//
// Every response gets a new random nonce, as `cspNonce`, which the pages
// put on each script written into them, such as
// <script nonce="{{ cspNonce }}">. The content security policy only lets
// those scripts and the website's own files run, so a script injected into
// a page cannot. The GOV.UK Frontend page template adds the nonce to its own
// script when `cspNonce` is set.
//
// The policy also stops other websites showing these pages in a frame, and
// forms sending anywhere else. In production, browsers are told to use only
// HTTPS. Locally there is no HTTPS, so they are not.
//
// It also keeps the website out of search results, because it is an
// experiment.
export default function setUpWebSecurity({ production }: WebSecurityOptions): Router {
  const router = express.Router()

  router.use((req, res, next) => {
    res.locals.cspNonce = crypto.randomBytes(16).toString('hex')
    next()
  })

  router.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", nonce],
          styleSrc: ["'self'", nonce],
          fontSrc: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          ...(production ? {} : { upgradeInsecureRequests: null }),
        },
      },
      crossOriginEmbedderPolicy: true,
      strictTransportSecurity: production,
    }),
  )

  router.use((req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow')
    next()
  })

  router.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n')
  })

  return router
}
