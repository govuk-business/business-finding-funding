import { createApp } from './server/app'
import { loadConfig } from './server/config'
import { log, setLogFormat } from './logger'

const config = loadConfig()
setLogFormat(config.logFormat)

const server = createApp(config).listen(config.port, () => {
  log.info(`Listening on port ${config.port}`)
})

// Heroku and Kubernetes ask the app to stop before they replace it. Finish
// the requests in progress first. Only once, so asking again cannot cut that
// short.
process.once('SIGTERM', () => {
  log.info('Asked to stop')
  server.close(() => process.exit(0))
})
