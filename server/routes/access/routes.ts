import express, { type Request, type RequestHandler, type Response, type Router } from 'express'
import { ACCESS_HOURS, canBeUsed, linkIdOf, type AccessLinks } from '../../data/accessLinks'
import { ACCESS_COOKIE, ACCESS_COOKIE_MAX_AGE_MS, PASSWORD_COOKIE } from '../../middleware/setUpSitePassword'
import { readCookie } from '../../utils/cookies'
import { LoggableError } from '../../utils/loggable'
import serviceUrl from '../../utils/serviceUrl'
import { formatDateAndTime } from '../journey/format'

// Access links for people taking part in user research: the team's page for
// creating them and switching them off, and the page a link opens.

const TEAM_PAGE = '/access-links'
// Open without the password: see server/middleware/setUpSitePassword.ts.
const LINK = '/access/:code'

export const DAYS = [1, 3, 7]
const DEFAULT_DAYS = 1
// Someone who changes device uses a second one.
const DEFAULT_USES = 2
const MAX_USES = 50
const MAX_LABEL_LENGTH = 50

interface AccessOptions {
  links?: AccessLinks
  session: RequestHandler
  serviceUrl?: string
  production: boolean
}

interface FormError {
  text: string
  href: string
}

function field(req: Request, name: string): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[name]
  return typeof value === 'string' ? value.trim() : ''
}

export default function accessRoutes(options: AccessOptions): Router {
  const { session, production } = options
  const router = express.Router()

  if (!options.links) {
    router.use([TEAM_PAGE, LINK], (req, res, next) => {
      next(new LoggableError('REDIS_URL is not set'))
    })
    return router
  }
  const { links } = options

  router.use([TEAM_PAGE, LINK], express.urlencoded({ extended: false, limit: '5kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  // Someone with an access link cannot make or see others.
  router.use(TEAM_PAGE, (req, res, next) => {
    if (res.locals.team) return next()
    return res.status(404).render('pages/pageNotFound')
  })

  async function teamPage(res: Response, shown: Record<string, unknown> = {}, status = 200): Promise<void> {
    const all = await links.list()
    res.status(status).render('pages/access/links', {
      accessHours: ACCESS_HOURS,
      days: DAYS,
      values: { label: '', days: String(DEFAULT_DAYS), uses: String(DEFAULT_USES) },
      links: all.map(link => ({ ...link, until: formatDateAndTime(link.expires), usable: canBeUsed(link) })),
      ...shown,
    })
  }

  router.get(TEAM_PAGE, async (req, res) => {
    await teamPage(res)
  })

  // The link is shown on the page this returns, and never again, because
  // only a fingerprint of it is kept.
  router.post(TEAM_PAGE, async (req, res) => {
    const values = { label: field(req, 'label'), days: field(req, 'days'), uses: field(req, 'uses') }
    const uses = /^\d{1,3}$/.test(values.uses) ? Number(values.uses) : 0
    const days = DAYS.find(option => String(option) === values.days)
    const errors: Record<string, FormError> = {}

    if (!values.label) errors.label = { text: 'Enter a label', href: '#label' }
    else if (values.label.length > MAX_LABEL_LENGTH)
      errors.label = { text: `Label must be ${MAX_LABEL_LENGTH} characters or less`, href: '#label' }
    if (!days) errors.days = { text: 'Select how long the link works for', href: '#days' }
    if (uses < 1 || uses > MAX_USES)
      errors.uses = { text: `Number of sign-ins must be between 1 and ${MAX_USES}`, href: '#uses' }

    if (!days || Object.keys(errors).length > 0) return teamPage(res, { values, errors }, 400)

    const address = serviceUrl(req, options)
    const code = await links.create({ label: values.label, days, uses })
    return teamPage(res, { created: { label: values.label, address: `${address}/access/${code}` } })
  })

  router.post(`${TEAM_PAGE}/switch-off`, async (req, res) => {
    await links.switchOff(field(req, 'id'))
    res.redirect(TEAM_PAGE)
  })

  const linkEnded = (res: Response): void => {
    res.status(404).render('pages/access/ended', { title: 'This link no longer works' })
  }

  // Whether this browser has access from this link. If it is from another
  // link, this is the next person to use the browser, so they start afresh.
  const alreadySignedIn = async (req: Request<{ code: string }>): Promise<boolean> => {
    const token = readCookie(req, ACCESS_COOKIE)
    if (!token) return false
    return (await links.access(token))?.linkId === linkIdOf(req.params.code)
  }

  // Opening the link does not use it, because email and chat services can
  // open links by themselves to check them. Only pressing Start does.
  router.get(LINK, async (req: Request<{ code: string }>, res) => {
    if (await alreadySignedIn(req)) return res.redirect('/')
    if (!(await links.usable(req.params.code))) return linkEnded(res)
    return res.render('pages/access/start', { code: req.params.code, accessHours: ACCESS_HOURS })
  })

  router.post(LINK, session, async (req: Request<{ code: string }>, res) => {
    if (await alreadySignedIn(req)) return res.redirect('/')
    const token = await links.signIn(req.params.code)
    if (!token) return linkEnded(res)

    // Two people may take part on the same laptop, one after the other.
    await req.session.clear()
    // Or the team may have created the link on it, and then handed it over.
    res.clearCookie(PASSWORD_COOKIE)
    res.cookie(ACCESS_COOKIE, token, {
      maxAge: ACCESS_COOKIE_MAX_AGE_MS,
      httpOnly: true,
      sameSite: 'lax',
      secure: production,
    })
    return res.redirect('/')
  })

  return router
}
