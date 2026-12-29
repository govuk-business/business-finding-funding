import { createClient } from '@redis/client'
import { log } from '../../logger'

// Connects to Redis. Heroku Redis needs an encrypted connection, but its
// certificates cannot be checked against a certificate authority, so
// Heroku's instructions are to turn that check off.
//
// `connected` settles once the first attempt to connect has ended, whether
// or not it worked.
export default function redisClient(url: string, keyPrefix: string) {
  const encrypted = url.startsWith('rediss:')
  const client = createClient({
    url,
    keyPrefix,
    socket: encrypted ? { tls: true, rejectUnauthorized: false, connectTimeout: 5000 } : { connectTimeout: 5000 },
    // Heroku closes connections that have been idle for 5 minutes.
    pingInterval: 60_000,
  })

  // The client reconnects by itself, so log the problem rather than stop.
  client.on('error', (err: Error) => {
    log.error(`Redis error: ${err.message}`)
  })
  const connected = client.connect().catch((err: Error) => {
    log.error(`Could not connect to Redis: ${err.message}`)
  })
  return { client, connected }
}
