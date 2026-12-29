import crypto from 'node:crypto'
import express, { type Router } from 'express'
import type { Config } from '../config'
import { session } from '../middleware/session'
import type { Services } from '../services'
import { log } from '../../logger'
import accessRoutes from './access/routes'
import { describeRoutes } from './describe/routes'
import fundingRoutes from './funding/routes'
import journeyRoutes from './journey/routes'
import { asksHowToStart, startPage, startRoutes } from './start'

// Locally, a missing SESSION_SECRET is made up when the app starts, so
// answers and emailed links stop working when it restarts.
function sessionSecret(config: Config): string | undefined {
  if (config.sessionSecret || config.production) return config.sessionSecret
  log.warn('SESSION_SECRET is not set, so answers will be lost when the app restarts')
  return crypto.randomBytes(32).toString('hex')
}

export default function routes(config: Config, services: Services): Router {
  const router = express.Router()

  const describe = Boolean(services.interpreter)
  const start = { describe, choice: config.startChoice }

  // When visitors are asked how they want to start, the choice is not also
  // offered on the start page.
  router.get('/', (req, res) => {
    res.render('pages/index', { describe: describe && !asksHowToStart(start) })
  })

  const secret = sessionSecret(config)
  const answers = session({ store: services.sessions, secret, production: config.production })

  router.use(
    accessRoutes({
      links: services.accessLinks,
      session: answers,
      serviceUrl: config.serviceUrl,
      production: config.production,
    }),
  )
  router.use(startRoutes({ ...start, session: answers }))
  router.use(journeyRoutes({ ...services, session: answers, startPage: startPage(start) }))
  if (services.interpreter) {
    router.use(
      describeRoutes({
        interpreter: services.interpreter,
        postcodes: services.postcodes,
        session: answers,
        startPage: startPage(start),
        maxQuestions: config.describeMaxQuestions,
      }),
    )
  }
  router.use(
    fundingRoutes({
      funding: services.funding,
      session: answers,
      resultsEmail: {
        notify: services.notify,
        templateId: config.notifyResultsTemplateId,
        serviceUrl: config.serviceUrl,
        secret,
        production: config.production,
      },
    }),
  )

  return router
}
