import { createApp } from './app'
import { loadConfig } from './config'
import { log, setLogFormat } from './log'

const config = loadConfig()
setLogFormat(config.logFormat)

const server = createApp(config).listen(config.port, () => {
  log.info(`Listening on port ${config.port}`)
})

// Heroku and Kubernetes ask the app to stop before they replace it. Finish
// the requests in progress first.
process.on('SIGTERM', () => {
  log.info('Asked to stop')
  server.close(() => process.exit(0))
})
