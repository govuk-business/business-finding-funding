import type { NextFunction, Request, Response } from 'express'
import { log } from '../logger'
import { loggableWithPlace } from './utils/loggable'

// The status and kind of a request that could not be read. Undefined for any
// other error.
function unreadableRequest(err: unknown): { status: number; type: string } | undefined {
  const { status, type } = (err ?? {}) as { status?: unknown; type?: unknown }
  if (typeof status !== 'number' || status < 400 || status >= 500) return undefined

  // The form reader refused it, for example because it is too large or has
  // too many fields.
  if (typeof type === 'string' && /^[a-z.]+$/.test(type)) return { status, type }
  // The address is not properly encoded, such as /saved-results/%E0%A4%A.
  if (err instanceof URIError) return { status, type: 'address.malformed' }
  return undefined
}

// Only the kind of error and where in the code it happened are logged,
// because an error can carry or quote what the visitor sent. A form with
// too many fields, for example, comes with the whole request, and an
// address that cannot be decoded is quoted in the error's message. A
// message is only logged if it was written to be (see server/utils/loggable.ts).
export default function errorHandler() {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const unreadable = unreadableRequest(err)

    if (unreadable) {
      log.warn(`A request could not be read: ${unreadable.status} ${unreadable.type}`)
    } else {
      log.error(loggableWithPlace(err))
    }
    res.status(unreadable?.status ?? 500).render('pages/error')
  }
}
