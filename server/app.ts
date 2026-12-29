import express, { type Express } from 'express'
import type { Config } from './config'
import errorHandler from './errorHandler'
import setUpHealthChecks from './middleware/setUpHealthChecks'
import setUpHttpsRedirect from './middleware/setUpHttpsRedirect'
import setUpRequestLog from './middleware/setUpRequestLog'
import setUpSitePassword from './middleware/setUpSitePassword'
import setUpStaticResources from './middleware/setUpStaticResources'
import setUpVisitorLimits from './middleware/setUpVisitorLimits'
import setUpWebSecurity from './middleware/setUpWebSecurity'
import routes from './routes'
import { createServices, type Services } from './services'
import nunjucksSetup from './utils/nunjucksSetup'

export default function createApp(config: Config, services: Services = createServices(config)): Express {
  const app = express()

  app.disable('x-powered-by')
  // Heroku's router, or the load balancer on AWS, is the one step between
  // the visitor and the website. Only trusted in production, where there is
  // one.
  if (config.production) app.set('trust proxy', 1)

  // One line in the logs for each request. First, so every request is logged.
  app.use(setUpRequestLog())
  nunjucksSetup(app, config.production)
  // Security headers, and keeping the website out of search results.
  app.use(setUpWebSecurity({ production: config.production }))
  // Before the redirect to HTTPS and the password, because Kubernetes checks
  // the app's health with plain HTTP, and a deploy checks it without the
  // password.
  app.use(setUpHealthChecks(config, services.sessions))
  app.use(setUpHttpsRedirect(config.production))
  app.use(
    setUpSitePassword({
      password: config.sitePassword,
      production: config.production,
      accessLinks: services.accessLinks,
    }),
  )
  app.use(setUpStaticResources())
  app.use(setUpVisitorLimits({ on: Boolean(config.sitePassword) }))

  app.use(routes(config, services))

  app.use((req, res) => {
    res.status(404).render('pages/pageNotFound')
  })
  app.use(errorHandler())

  return app
}
