import express, { type Request, type Response, type Router } from 'express'
import { readCookie } from '../utils/cookies'
import RateLimit from '../utils/rateLimit'
import { ACCESS_COOKIE } from './setUpSitePassword'

const MINUTE_MS = 60 * 1000

// The most that one visitor can ask for, so that nobody with a valid link
// can overload the website, or use up what everyone shares: the calls to the
// AI step, and to Companies House. One run through the questions is about 15
// to 25 pages, each with an answer to send, and at most 4 calls to the AI
// step.
//
// Someone with an access link is counted by their own access. The team share
// one password, so they are counted by IP address, which a whole office may
// share, and their limits are higher.
const LIMITS = {
  participant: { requestsPerMinute: 60, aiCallsPerHour: 20 },
  team: { requestsPerMinute: 120, aiCallsPerHour: 60 },
}

interface VisitorLimitsOptions {
  // Off without the site password, which is only when running locally.
  on: boolean
}

// Counts requests, and sets res.locals.mayUseAi for the pages that
// call the AI step. Comes after the password, which says who the visitor is,
// and after the files under /assets, which do not count.
export default function setUpVisitorLimits({ on }: VisitorLimitsOptions): Router {
  const router = express.Router()

  if (!on) {
    router.use((req, res, next) => {
      res.locals.mayUseAi = () => true
      next()
    })
    return router
  }

  const limitsFor = ({ requestsPerMinute, aiCallsPerHour }: (typeof LIMITS)['team']) => ({
    requests: new RateLimit(requestsPerMinute, MINUTE_MS),
    aiCalls: new RateLimit(aiCallsPerHour, 60 * MINUTE_MS),
  })
  const participant = limitsFor(LIMITS.participant)
  const team = limitsFor(LIMITS.team)

  router.use((req: Request, res: Response, next) => {
    const { requests, aiCalls } = res.locals.accessEnds ? participant : team
    const visitor = res.locals.accessEnds ? readCookie(req, ACCESS_COOKIE) : (req.ip ?? '')

    res.locals.mayUseAi = () => aiCalls.take(visitor)
    if (requests.take(visitor)) return next()
    return res.status(429).set('Retry-After', '60').render('pages/tooManyRequests')
  })

  return router
}
