import { createClient } from '@redis/client'
import type { Answers } from '../routes/journey/answers'
import { LoggableError } from '../utils/loggable'
import { log } from '../../logger'

// Where the visitor's answers are kept: Redis for the live service, or
// memory. The cookie that points to them, and reading them before each page,
// are in server/middleware/session.ts.

// Answers are kept for this long after they were last used.
export const SESSION_HOURS = 24
const SESSION_SECONDS = SESSION_HOURS * 60 * 60

export interface SessionStore {
  // Returns the answers and keeps them for another SESSION_HOURS, or
  // undefined if there are none.
  get: (id: string) => Promise<Answers | undefined>
  set: (id: string, answers: Answers) => Promise<void>
  delete: (id: string) => Promise<void>
  // Throws an error if the answers cannot be read or saved.
  check: () => Promise<void>
}

// Redis, for the live service. Heroku Redis needs an encrypted connection,
// but its certificates cannot be checked against a certificate authority,
// so Heroku's instructions are to turn that check off.
export function redisStore(
  url: string,
  { keyPrefix = 'session:' } = {},
): SessionStore & { close: () => Promise<void> } {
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

  return {
    async get(id) {
      await connected
      const value = await client.getEx(id, { type: 'EX', value: SESSION_SECONDS })
      if (!value) return undefined

      try {
        return JSON.parse(value) as Answers
      } catch {
        // The error from reading it would quote part of the answers.
        throw new LoggableError('The saved answers could not be read')
      }
    },
    async set(id, answers) {
      await connected
      await client.set(id, JSON.stringify(answers), { expiration: { type: 'EX', value: SESSION_SECONDS } })
    },
    async delete(id) {
      await connected
      await client.del(id)
    },
    // Fails at once if Redis is not connected, and after 2 seconds if it
    // does not answer, rather than waiting for it to come back, so the
    // health check always answers.
    async check() {
      if (!client.isReady) throw new Error('Not connected to Redis')
      await client.withAbortSignal(AbortSignal.timeout(2000)).ping()
    },
    // Does not wait for a connection that may never be made.
    async close() {
      if (client.isOpen) client.destroy()
    },
  }
}

// Keeps answers in memory, for running locally without Redis and for
// tests. They are lost when the app restarts.
export class MemoryStore implements SessionStore {
  private readonly sessions = new Map<string, { answers: string; expires: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  async get(id: string): Promise<Answers | undefined> {
    const kept = this.sessions.get(id)
    if (!kept || kept.expires <= this.now()) {
      this.sessions.delete(id)
      return undefined
    }
    kept.expires = this.now() + SESSION_SECONDS * 1000
    return JSON.parse(kept.answers) as Answers
  }

  async set(id: string, answers: Answers): Promise<void> {
    this.sessions.set(id, { answers: JSON.stringify(answers), expires: this.now() + SESSION_SECONDS * 1000 })
  }

  async delete(id: string): Promise<void> {
    this.sessions.delete(id)
  }

  async check(): Promise<void> {
    // Memory is always there.
  }
}
