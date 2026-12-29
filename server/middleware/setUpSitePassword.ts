import crypto from 'node:crypto'
import { promisify } from 'node:util'
import express, { type Router } from 'express'
import { readCookie, safeEqual } from '../utils/cookies'
import { log } from '../../logger'
import type { AccessLinks } from '../data/accessLinks'
import RateLimit from '../utils/rateLimit'

export const PASSWORD_COOKIE = 'site-password'
const COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// The health checks and /robots.txt are answered before the password, in
// server/app.ts. /access/{code} is where an access link goes. Capital letters
// and a slash at the end are allowed, because Express allows them too.
const OPEN_PATHS = [/^\/password\/?$/i, /^\/access\/[^/]+\/?$/i, /^\/assets\//i]

// Shows that someone signed in with an access link (see
// server/routes/access/routes.ts). It is kept for longer than their access
// lasts, so that they are told it has ended, not asked for the password.
export const ACCESS_COOKIE = 'access'
export const ACCESS_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

// From one IP address, which a whole office may share. Every attempt counts,
// so that the limit cannot be passed by sending many at once.
const MAX_ATTEMPTS = 20
const ATTEMPTS_MINUTES = 15

interface PasswordOptions {
  password?: string
  production: boolean
  // Undefined in production if REDIS_URL is not set.
  accessLinks?: AccessLinks
}

const scrypt = promisify(crypto.scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>

// The cookie holds a signature made with a key derived from the password,
// rather than the password or a hash of it. scrypt is deliberately slow, so
// the password cannot be guessed quickly from a copied cookie.
async function signInToken(password: string): Promise<string> {
  const key = await scrypt(password, 'site-password', 32)
  return crypto.createHmac('sha256', key).update('signed-in').digest('hex')
}

// Only allow redirects to paths on this site.
function safeReturnUrl(value: unknown): string {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : '/'
}

// Asks for the team's shared password before showing any page, unless the
// visitor has signed in with an access link. Once the password is entered,
// a cookie signed with a key derived from the password keeps the visitor
// signed in, so changing the password signs the whole team out.
//
// Sets res.locals.team for the team, and res.locals.accessEnds for someone
// with an access link.
export default function setUpSitePassword({ password, production, accessLinks }: PasswordOptions): Router {
  const router = express.Router()

  if (!password) {
    if (production) {
      router.use((req, res) => {
        res.status(503).type('text/plain').send('This site is not available because SITE_PASSWORD is not set.')
      })
    } else {
      log.warn('SITE_PASSWORD is not set, so password protection is turned off')
      router.use((req, res, next) => {
        res.locals.team = true
        next()
      })
    }
    return router
  }

  // Worked out once, when the app starts.
  const expected = signInToken(password)
  const attempts = new RateLimit(MAX_ATTEMPTS, ATTEMPTS_MINUTES * 60 * 1000)

  router.use(async (req, res, next) => {
    if (OPEN_PATHS.some(path => path.test(req.path))) return next()
    if (safeEqual(readCookie(req, PASSWORD_COOKIE), await expected)) {
      res.locals.team = true
      return next()
    }

    // Looked up for every page, so that switching off a link works at once.
    const access = readCookie(req, ACCESS_COOKIE)
    if (access) {
      res.locals.accessEnds = (await accessLinks?.access(access))?.ends
      if (res.locals.accessEnds) return next()
      return res.status(403).render('pages/access/ended', { title: 'Your access has ended' })
    }
    return res.redirect(`/password?returnUrl=${encodeURIComponent(req.originalUrl)}`)
  })

  router.get('/password', (req, res) => {
    res.render('pages/password', { returnUrl: safeReturnUrl(req.query.returnUrl) })
  })

  router.post('/password', express.urlencoded({ extended: false }), async (req, res) => {
    const body: Record<string, unknown> = req.body ?? {}
    const returnUrl = safeReturnUrl(body.returnUrl)
    if (!attempts.take(req.ip ?? '')) {
      return res.status(429).render('pages/password', {
        returnUrl,
        error: `Too many attempts. Try again in ${ATTEMPTS_MINUTES} minutes`,
      })
    }

    const attempt = typeof body.password === 'string' ? body.password : ''

    if (!safeEqual(await signInToken(attempt), await expected)) {
      return res.status(401).render('pages/password', { returnUrl, error: 'The password is not correct' })
    }

    res.cookie(PASSWORD_COOKIE, await expected, {
      maxAge: COOKIE_MAX_AGE_MS,
      httpOnly: true,
      sameSite: 'lax',
      secure: production,
    })
    // Whoever signs in is now the team, whatever link this browser used.
    res.clearCookie(ACCESS_COOKIE)
    return res.redirect(returnUrl)
  })

  return router
}
