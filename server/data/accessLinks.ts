import crypto from 'node:crypto'
import redisClient from './redis'

// Links that let people taking part in user research use the website without
// the team's password. Kept in Redis for the live service, or in memory. The
// pages are in server/routes/access/routes.ts.

// How long someone can use the website for after they press Start.
export const ACCESS_HOURS = 2
const ACCESS_MS = ACCESS_HOURS * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
// Redis keeps a link for this much longer than it could be needed, in case
// its clock and ours differ.
const MARGIN_MS = 5 * 60 * 1000

export interface NewLink {
  // What the team calls it, such as "Session 3".
  label: string
  // How long the link can be used to sign in.
  days: number
  // How many times it can be used to sign in.
  uses: number
}

export interface AccessLink {
  // A fingerprint of the code in the link. The code cannot be worked out
  // from it, so nobody who can read Redis, or the team's page, can sign in.
  id: string
  label: string
  expires: Date
  uses: number
  used: number
}

export interface Access {
  linkId: string
  ends: Date
}

export interface AccessLinks {
  // Returns the code for the link, which is not kept.
  create: (link: NewLink) => Promise<string>
  // Newest expiry first. Includes a link that can no longer be used while
  // someone who used it could still be signed in.
  list: () => Promise<AccessLink[]>
  // Whether someone could sign in with this code now.
  usable: (code: string) => Promise<boolean>
  // Uses the link once, and returns the token that shows someone is signed
  // in, or undefined if the link cannot be used.
  signIn: (code: string) => Promise<string | undefined>
  // This person's access, or undefined if it has ended.
  access: (token: string) => Promise<Access | undefined>
  // Also ends the access of everyone who signed in with it.
  switchOff: (id: string) => Promise<void>
}

const randomCode = (): string => crypto.randomBytes(32).toString('base64url')
// The code is long and random, so it does not need a slow hash.
const fingerprint = (code: string): string => crypto.createHash('sha256').update(code).digest('hex')

// The ID of the link that has this code.
export const linkIdOf = fingerprint

export function canBeUsed({ expires, uses, used }: AccessLink, now = Date.now()): boolean {
  return expires.getTime() > now && used < uses
}

const byExpiry = (a: AccessLink, b: AccessLink): number => b.expires.getTime() - a.expires.getTime()

// Counts the use and signs the person in as one step, so that two people
// pressing Start at the same moment cannot both have the last use.
const SIGN_IN = `
local link = redis.call('HMGET', KEYS[1], 'expires', 'uses', 'used')
if not link[1] or tonumber(link[1]) <= tonumber(ARGV[1]) or tonumber(link[3]) >= tonumber(link[2]) then return 0 end
redis.call('HINCRBY', KEYS[1], 'used', 1)
redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
return 1`

// Three kinds of key, after the prefix:
//
// - link:{id} is a link. Redis deletes it once nobody could still be signed
//   in with it
// - sign-in:{fingerprint of the token} is one person's access, and holds the
//   link's ID. Redis deletes it when their access ends
// - links is the IDs of the links, for the team's page
export function redisAccessLinks(
  url: string,
  { keyPrefix = 'access:' } = {},
): AccessLinks & { close: () => Promise<void> } {
  const { client, connected } = redisClient(url, keyPrefix)

  async function read(id: string): Promise<AccessLink | undefined> {
    const { label, expires, uses, used } = await client.hGetAll(`link:${id}`)
    if (!expires) return undefined
    return { id, label, expires: new Date(Number(expires)), uses: Number(uses), used: Number(used) }
  }

  return {
    async create({ label, days, uses }) {
      await connected
      const code = randomCode()
      const id = fingerprint(code)
      const expires = Date.now() + days * DAY_MS

      await client
        .multi()
        .hSet(`link:${id}`, { label, expires, uses, used: 0 })
        .pExpireAt(`link:${id}`, expires + ACCESS_MS + MARGIN_MS)
        .sAdd('links', id)
        .exec()
      return code
    },
    async list() {
      await connected
      const ids = await client.sMembers('links')
      const links = await Promise.all(ids.map(read))
      const gone = ids.filter((_, i) => !links[i])
      if (gone.length > 0) await client.sRem('links', gone)
      return links.filter(link => link !== undefined).sort(byExpiry)
    },
    async usable(code) {
      await connected
      const link = await read(fingerprint(code))
      return link !== undefined && canBeUsed(link)
    },
    async signIn(code) {
      await connected
      const id = fingerprint(code)
      const token = randomCode()
      const done = await client.eval(SIGN_IN, {
        keys: [`link:${id}`, `sign-in:${fingerprint(token)}`],
        arguments: [String(Date.now()), id, String(ACCESS_MS)],
      })
      return done === 1 ? token : undefined
    },
    async access(token) {
      await connected
      const key = `sign-in:${fingerprint(token)}`
      const [id, ends] = await Promise.all([client.get(key), client.pExpireTime(key)])
      if (!id || ends <= 0) return undefined
      return (await client.exists(`link:${id}`)) ? { linkId: id, ends: new Date(ends) } : undefined
    },
    async switchOff(id) {
      await connected
      await client.multi().del(`link:${id}`).sRem('links', id).exec()
    },
    async close() {
      if (client.isOpen) client.destroy()
    },
  }
}

// Keeps links in memory, for running locally without Redis and for tests.
export class MemoryAccessLinks implements AccessLinks {
  private readonly links = new Map<string, AccessLink>()

  private readonly signIns = new Map<string, { id: string; ends: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  async create({ label, days, uses }: NewLink): Promise<string> {
    const code = randomCode()
    const id = fingerprint(code)
    this.links.set(id, { id, label, expires: new Date(this.now() + days * DAY_MS), uses, used: 0 })
    return code
  }

  async list(): Promise<AccessLink[]> {
    return [...this.links.values()].filter(link => link.expires.getTime() + ACCESS_MS > this.now()).sort(byExpiry)
  }

  async usable(code: string): Promise<boolean> {
    const link = this.links.get(fingerprint(code))
    return link !== undefined && canBeUsed(link, this.now())
  }

  async signIn(code: string): Promise<string | undefined> {
    const link = this.links.get(fingerprint(code))
    if (!link || !canBeUsed(link, this.now())) return undefined
    link.used += 1
    const token = randomCode()
    this.signIns.set(fingerprint(token), { id: link.id, ends: this.now() + ACCESS_MS })
    return token
  }

  async access(token: string): Promise<Access | undefined> {
    const signIn = this.signIns.get(fingerprint(token))
    if (!signIn || signIn.ends <= this.now() || !this.links.has(signIn.id)) return undefined
    return { linkId: signIn.id, ends: new Date(signIn.ends) }
  }

  async switchOff(id: string): Promise<void> {
    this.links.delete(id)
  }
}
