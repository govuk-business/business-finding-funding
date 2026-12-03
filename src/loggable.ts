// What a visitor typed must never be written to the logs. An error's message
// can quote whatever was being worked on when it happened, so the message of
// an error is only logged if the error was made here, with a message written
// to be logged. Any other error is logged by its kind alone.

// An error whose message was written to be logged, and holds nothing a
// visitor typed. For example "postcodes.io returned 500".
export class LoggableError extends Error {}

// What to write to the logs about an error.
export function loggable (err: unknown): string {
  if (err instanceof LoggableError) return err.message
  return `an unexpected ${err instanceof Error && /^\w{1,40}$/.test(err.name) ? err.name : 'error'}`
}

// The same, followed by the lines of the stack that say where in the code
// the error happened. A stack begins with the message, which can run over
// several lines, so everything up to the end of the message is left out.
export function loggableWithPlace (err: unknown): string {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return loggable(err)

  const start = err.message ? err.stack.indexOf(err.message) : -1
  const after = start < 0 ? err.stack : err.stack.slice(start + err.message.length)
  return [loggable(err), ...after.split('\n').filter((line) => /^\s+at /.test(line))].join('\n')
}
