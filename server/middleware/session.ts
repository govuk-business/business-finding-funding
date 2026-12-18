import crypto from 'node:crypto'
import type { RequestHandler } from 'express'
import { readCookie, safeEqual } from '../utils/cookies'
import type { Answers } from '../routes/journey/answers'
import type { SessionStore } from '../data/sessionStore'
import { LoggableError } from '../utils/loggable'

// Keeps the visitor's answers in Redis. The browser only holds a cookie
// with a random session ID, signed with SESSION_SECRET. The stores are in
// server/data/sessionStore.ts.

const COOKIE_NAME = 'session'

export interface Session {
  answers: Answers
  save: (answers: Answers) => Promise<void>
  // Deletes the answers and the cookie, so the next visitor to use the
  // browser cannot see them.
  clear: () => Promise<void>
}

function sign(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url')
}

// Returns the session ID from the cookie, or undefined if it is missing or
// has been changed.
export function sessionId(cookie: string, secret: string): string | undefined {
  const [id, signature] = cookie.split('.')
  return id && signature && safeEqual(signature, sign(id, secret)) ? id : undefined
}

interface SessionOptions {
  store?: SessionStore
  secret?: string
  production: boolean
}

// Reads the visitor's answers before each page, and saves them when they
// change. A session ID is only given out when there is something to save.
export function session({ store, secret, production }: SessionOptions): RequestHandler {
  if (!secret || !store) {
    const missing = !secret ? 'SESSION_SECRET' : 'REDIS_URL'
    return (req, res, next) => {
      next(new LoggableError(`${missing} is not set`))
    }
  }
  const key = secret
  const sessions = store

  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: production } as const

  return async (req, res, next) => {
    // Every page that reads the answers may show them, so the browser is
    // told not to keep a copy. Otherwise its Back button could show them
    // after the visitor has started again, or to the next person to use it.
    res.set('Cache-Control', 'no-store')
    res.locals.showsAnswers = true

    let id = sessionId(readCookie(req, COOKIE_NAME), key)

    req.session = {
      answers: (id && (await sessions.get(id))) || {},
      async save(answers) {
        this.answers = answers
        if (!id) {
          id = crypto.randomBytes(32).toString('base64url')
          res.cookie(COOKIE_NAME, `${id}.${sign(id, key)}`, cookieOptions)
        }
        await sessions.set(id, answers)
      },
      async clear() {
        this.answers = {}
        if (!id) return
        await sessions.delete(id)
        res.clearCookie(COOKIE_NAME, cookieOptions)
        id = undefined
      },
    }
    next()
  }
}
