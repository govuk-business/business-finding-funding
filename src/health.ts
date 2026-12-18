import express, { type Router } from 'express'
import { monitoringMiddleware } from '@ministryofjustice/hmpps-monitoring'
import type { Config } from './config'
import { log } from './log'
import type { SessionStore } from './session'

type HealthComponent = NonNullable<Parameters<typeof monitoringMiddleware>[0]['healthComponents']>[number]

// Redis is where visitors' answers are kept, so the app is not healthy
// without it. Not checked when there is no store, which only happens in
// production when REDIS_URL is not set, and then the pages say so.
function redisHealth (sessions?: SessionStore): HealthComponent {
  return {
    isEnabled: () => sessions !== undefined,
    health: async () => {
      try {
        await sessions?.check()
        return { name: 'redis', status: 'UP' }
      } catch (err) {
        log.error(`Health check failed, because Redis could not be reached: ${(err as Error).message}`)
        return { name: 'redis', status: 'DOWN' }
      }
    }
  }
}

// In production, every page is closed until SITE_PASSWORD is set (see
// src/password.ts). Reported here too, so a deploy without it fails its
// health check and is rolled back.
function sitePasswordHealth (config: Config): HealthComponent {
  return {
    isEnabled: () => config.production,
    health: async () => ({ name: 'sitePassword', status: config.sitePassword ? 'UP' : 'DOWN' })
  }
}

// The health checks, from the HMPPS monitoring package, as in the Funding
// admin and other services built on the HMPPS TypeScript template:
//
// - /ping says the app is running, and is the one for Kubernetes to call
// - /health also says whether Redis is working and, in production, whether
//   the site password is set, and which commit is running, so a deploy can
//   check the new version is the one answering
// - /info says what was deployed
//
// None of them needs the password, and none shows anything secret.
export function healthChecks (config: Config, sessions?: SessionStore): Router {
  const router = express.Router()

  const middleware = monitoringMiddleware({
    applicationInfo: {
      applicationName: 'business-finding-funding',
      buildNumber: config.buildNumber,
      gitRef: config.gitRef,
      branchName: config.branchName,
      productId: 'finding-funding'
    },
    healthComponents: [redisHealth(sessions), sitePasswordHealth(config)]
  })

  router.get('/health', middleware.health)
  router.get('/info', middleware.info)
  router.get('/ping', middleware.ping)

  return router
}
