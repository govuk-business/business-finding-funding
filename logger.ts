import { AsyncLocalStorage } from 'node:async_hooks'

// Writing to the logs.
//
// In production, each line is a JSON object in the Elastic Common Schema, the
// same shape as the funding data API's, so a log service can search both by
// field. Locally, lines are plain text, as console.log writes them, and the
// request log is left out to keep the terminal readable. The format is set
// from LOG_FORMAT when the app starts: see server/config.ts and server.ts.
//
// Every line written while a request is being handled carries that request's
// identifier, so the lines for one request can be found together, and matched
// to the funding data API's lines for the calls it made.
//
// Nothing a visitor typed is ever logged: see server/utils/loggable.ts.

export type LogFormat = 'json' | 'text'
type Level = 'INFO' | 'WARN' | 'ERROR'

// Values for one line, by their name in the Elastic Common Schema, such as
// "url.path".
export type Fields = Record<string, string | number | undefined>

let format: LogFormat = 'text'

export function setLogFormat(value: LogFormat): void {
  format = value
}

export function logFormat(): LogFormat {
  return format
}

const requestContext = new AsyncLocalStorage<{ requestId: string }>()

// The identifier of the request being handled, if there is one.
export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId
}

// Runs something as part of the request with this identifier.
export function withRequestId<T>(requestId: string, run: () => T): T {
  return requestContext.run({ requestId }, run)
}

export const log = {
  info: (message: string, fields?: Fields) => {
    write('INFO', message, fields)
  },
  warn: (message: string, fields?: Fields) => {
    write('WARN', message, fields)
  },
  error: (message: string, fields?: Fields) => {
    write('ERROR', message, fields)
  },
}

function write(level: Level, message: string, fields: Fields = {}): void {
  // Looked up each time, because the tests replace these to read the logs.
  // eslint-disable-next-line no-console
  const print = { ERROR: console.error, WARN: console.warn, INFO: console.log }[level]
  if (format === 'text') {
    print(message)
    return
  }

  const line: Record<string, unknown> = {
    '@timestamp': new Date().toISOString(),
    log: { level },
    service: { name: 'business-finding-funding' },
    message,
  }
  const all: Fields = { 'http.request.id': currentRequestId(), ...fields, 'ecs.version': '8.11' }
  for (const [name, value] of Object.entries(all)) {
    if (value !== undefined) place(line, name.split('.'), value)
  }
  print(JSON.stringify(line))
}

// Puts a value at a dotted name, so "url.path" becomes { url: { path } }, as
// the API writes it.
function place(into: Record<string, unknown>, [first, ...rest]: string[], value: unknown): void {
  // The line is built up in place, one name at a time.
  if (rest.length === 0) {
    // eslint-disable-next-line no-param-reassign
    into[first] = value
    return
  }
  // eslint-disable-next-line no-param-reassign
  const inner = (into[first] ??= {}) as Record<string, unknown>
  place(inner, rest, value)
}
