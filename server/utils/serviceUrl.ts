import type { Request } from 'express'
import { LoggableError } from './loggable'

// Where a link to this website that is sent to someone points. Taken from
// the request when running locally.
export default function serviceUrl(
  req: Request,
  { serviceUrl: configured, production }: { serviceUrl?: string; production: boolean },
): string {
  if (configured) return configured
  if (production) throw new LoggableError('SERVICE_URL is not set')
  return `${req.protocol}://${req.get('host')}`
}
