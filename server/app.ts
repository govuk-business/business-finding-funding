import crypto from 'node:crypto'
import path from 'node:path'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import nunjucks from 'nunjucks'
import {
  CompaniesHouseApi,
  FakeCompaniesHouse,
  missingCompaniesHouse,
  type CompaniesHouse,
} from './data/companiesHouse'
import type { Config } from './config'
import { AnthropicInterpreter } from './data/interpreter/anthropic'
import type { Interpreter } from './data/interpreter/interpreter'
import limited from './data/interpreter/limit'
import MadeUpInterpreter from './data/interpreter/madeUp'
import { describeRoutes } from './routes/describe/routes'
import fundingRoutes from './routes/funding/routes'
import { fileFunding, FundingApi, type FundingSource } from './data/funding/source'
import healthChecks from './middleware/setUpHealthChecks'
import journeyRoutes from './routes/journey/routes'
import { log, requestLog } from '../logger'
import { loggableWithPlace } from './utils/loggable'
import { FakeNotify, missingNotify, NotifyApi, type Notify } from './data/notify'
import passwordProtection from './middleware/setUpSitePassword'
import { PostcodesIo, type PostcodeLookup } from './data/postcodes'
import { MemoryStore, redisStore, session, type SessionStore } from './middleware/session'
import { asksHowToStart, startPage, startRoutes } from './routes/start'
import webSecurity from './middleware/setUpWebSecurity'

const govukFrontendDist = path.join(path.dirname(require.resolve('govuk-frontend/package.json')), 'dist')

// The build copies server/views into dist/server/views, so this works for both.
const viewsDir = path.join(__dirname, 'views')

export interface Services {
  companiesHouse: CompaniesHouse
  postcodes: PostcodeLookup
  funding: FundingSource
  notify: Notify
  // Undefined in production if REDIS_URL is not set.
  sessions?: SessionStore
  // The AI step for describing a business in your own words. That route is
  // not offered without it.
  interpreter?: Interpreter
}

// Uses made-up Companies House data, and does not send emails, when running
// locally without API keys. Reads the funding schemes from the funding data
// API when FUNDING_API_URL is set, sending FUNDING_API_TOKEN if there is
// one, and from the data file otherwise. Keeps
// answers in memory when running locally without Redis. Reads descriptions
// of a business with Anthropic's API when ANTHROPIC_API_KEY is set. Without
// it, uses a made-up AI step when running locally, and does not offer that
// route in production.
export function createServices(config: Config): Services {
  let companiesHouse: CompaniesHouse

  if (config.companiesHouseApiKey) {
    companiesHouse = new CompaniesHouseApi(config.companiesHouseApiKey)
  } else if (config.production) {
    companiesHouse = missingCompaniesHouse
  } else {
    log.warn('COMPANIES_HOUSE_API_KEY is not set, so made-up companies will be used')
    companiesHouse = new FakeCompaniesHouse()
  }

  let notify: Notify

  if (config.notifyApiKey) {
    notify = new NotifyApi(config.notifyApiKey)
  } else if (config.production) {
    notify = missingNotify
  } else {
    log.warn('NOTIFY_API_KEY is not set, so emails will not be sent')
    notify = new FakeNotify(true)
  }

  const funding = config.fundingApiUrl ? new FundingApi(config.fundingApiUrl, config.fundingApiToken) : fileFunding()

  let sessions: SessionStore | undefined

  if (config.redisUrl) {
    sessions = redisStore(config.redisUrl)
  } else if (!config.production) {
    log.warn('REDIS_URL is not set, so answers will be kept in memory and lost when the app restarts')
    sessions = new MemoryStore()
  }

  let interpreter: Interpreter | undefined

  if (config.anthropicApiKey) {
    interpreter = limited(
      new AnthropicInterpreter({ apiKey: config.anthropicApiKey, model: config.anthropicModel }),
      config.describeMaxCallsPerHour,
    )
  } else if (!config.production) {
    log.warn(
      'ANTHROPIC_API_KEY is not set, so describing a business in your own words uses a made-up AI step, which only looks for key words',
    )
    interpreter = new MadeUpInterpreter()
  }

  return { companiesHouse, postcodes: new PostcodesIo(), funding, notify, sessions, interpreter }
}

// Locally, a missing SESSION_SECRET is made up when the app starts, so
// answers and emailed links stop working when it restarts.
function sessionSecret(config: Config): string | undefined {
  if (config.sessionSecret || config.production) return config.sessionSecret
  log.warn('SESSION_SECRET is not set, so answers will be lost when the app restarts')
  return crypto.randomBytes(32).toString('hex')
}

// The status and kind of a request that could not be read. Undefined for any
// other error.
function unreadableRequest(err: unknown): { status: number; type: string } | undefined {
  const { status, type } = (err ?? {}) as { status?: unknown; type?: unknown }
  if (typeof status !== 'number' || status < 400 || status >= 500) return undefined

  // The form reader refused it, for example because it is too large or has
  // too many fields.
  if (typeof type === 'string' && /^[a-z.]+$/.test(type)) return { status, type }
  // The address is not properly encoded, such as /saved-results/%E0%A4%A.
  if (err instanceof URIError) return { status, type: 'address.malformed' }
  return undefined
}

export function createApp(config: Config, services: Services = createServices(config)): Express {
  const app = express()

  app.disable('x-powered-by')

  // One line in the logs for each request. First, so every request is logged.
  app.use(requestLog)

  nunjucks.configure([viewsDir, govukFrontendDist], {
    autoescape: true,
    express: app,
    noCache: !config.production,
  })
  app.set('view engine', 'njk')

  // Security headers, and keeping the website out of search results. See
  // server/middleware/setUpWebSecurity.ts.
  app.use(webSecurity({ production: config.production }))

  // Before the redirect to HTTPS and the password, because Kubernetes checks
  // the app's health with plain HTTP, and a deploy checks it without the
  // password.
  app.use(healthChecks(config, services.sessions))

  // Heroku ends HTTPS at its router, as a load balancer will on AWS, so
  // trust its X-Forwarded-Proto header and send any plain HTTP requests to
  // HTTPS.
  if (config.production) {
    app.set('trust proxy', 1)
    app.use((req, res, next) => {
      if (req.secure) return next()
      return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`)
    })
  }

  app.use(passwordProtection({ password: config.sitePassword, production: config.production }))

  app.use('/assets', express.static(path.join(govukFrontendDist, 'govuk', 'assets')))

  for (const file of ['govuk-frontend.min.css', 'govuk-frontend.min.js']) {
    app.get(`/assets/${file}`, (req, res) => {
      res.sendFile(path.join(govukFrontendDist, 'govuk', file))
    })
  }

  const describe = Boolean(services.interpreter)
  const start = { describe, choice: config.startChoice }

  // When visitors are asked how they want to start, the choice is not also
  // offered on the start page.
  app.get('/', (req, res) => {
    res.render('pages/index', { describe: describe && !asksHowToStart(start) })
  })

  const secret = sessionSecret(config)
  const answers = session({ store: services.sessions, secret, production: config.production })

  app.use(startRoutes({ ...start, session: answers }))
  app.use(journeyRoutes({ ...services, session: answers, startPage: startPage(start) }))
  if (services.interpreter) {
    app.use(
      describeRoutes({
        interpreter: services.interpreter,
        postcodes: services.postcodes,
        session: answers,
        startPage: startPage(start),
        maxQuestions: config.describeMaxQuestions,
      }),
    )
  }
  app.use(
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

  app.use((req, res) => {
    res.status(404).render('pages/pageNotFound')
  })

  // Only the kind of error and where in the code it happened are logged,
  // because an error can carry or quote what the visitor sent. A form with
  // too many fields, for example, comes with the whole request, and an
  // address that cannot be decoded is quoted in the error's message. A
  // message is only logged if it was written to be (see server/utils/loggable.ts).
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const unreadable = unreadableRequest(err)

    if (unreadable) {
      log.warn(`A request could not be read: ${unreadable.status} ${unreadable.type}`)
    } else {
      log.error(loggableWithPlace(err))
    }
    res.status(unreadable?.status ?? 500).render('pages/error')
  })

  return app
}
