import { createApp } from './app'
import { loadConfig } from './config'
import { log, setLogFormat } from './log'

const config = loadConfig()
setLogFormat(config.logFormat)

createApp(config).listen(config.port, () => {
  log.info(`Listening on port ${config.port}`)
})
