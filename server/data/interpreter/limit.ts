import { LoggableError } from '../../utils/loggable'
import type { Interpreter } from './interpreter'

const HOUR_MS = 60 * 60 * 1000

// Stops the AI step being called more than a set number of times in an hour,
// for all visitors together, so that a mistake or misuse cannot run up cost.
// Over the limit the call fails, and the normal question pages take over.
//
// The count is kept in this process. With more than one running, each has
// its own count, so the provider's spending limit is still needed.
export default function limited(
  interpreter: Interpreter,
  maxPerHour: number,
  now: () => number = Date.now,
): Interpreter {
  let calls: number[] = []

  return {
    madeUp: interpreter.madeUp,
    async interpret(conversation) {
      calls = calls.filter(time => time > now() - HOUR_MS)
      if (calls.length >= maxPerHour)
        throw new LoggableError(`The limit of ${maxPerHour} calls to the AI step in an hour has been reached`)

      calls.push(now())
      return interpreter.interpret(conversation)
    },
  }
}
