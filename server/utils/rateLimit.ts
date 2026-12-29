import crypto from 'node:crypto'

// Counts how often something has happened in a window of time, for each key,
// such as an IP address. The count is kept in this process, so with more
// than one running, each has its own. It holds at most `maxKeys`, forgetting
// the one least recently used first, so that a flood of new keys cannot fill
// the memory. Keys are kept as fingerprints, because one can be an IP
// address, or what shows that someone is signed in.
export default class RateLimit {
  private readonly times = new Map<string, number[]>()

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000,
  ) {}

  // Counts one more for the visitor, and says whether it is within the limit.
  take(visitor: string): boolean {
    const key = crypto.createHash('sha256').update(visitor).digest('hex')
    const recent = (this.times.get(key) ?? []).filter(time => time > this.now() - this.windowMs)
    const allowed = recent.length < this.limit
    if (allowed) recent.push(this.now())

    // Deleted first, so the map keeps the keys in the order they were used.
    this.times.delete(key)
    this.times.set(key, recent)
    if (this.times.size > this.maxKeys) this.times.delete(this.times.keys().next().value!)
    return allowed
  }
}
