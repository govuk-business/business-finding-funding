import express, { type Request, type RequestHandler, type Router } from 'express'
import { DESCRIBE } from './journey/steps'
import { log } from '../../logger'

// The way into the journey. The start page's links begin again, and, when
// the choice is turned on, the visitor then chooses how to tell us about
// their business: by answering the questions, or in their own words.

export const HOW_TO_START = '/how-to-start'
const FIRST_QUESTION = '/business-name'

const ROUTES = ['questions', 'describe'] as const
type Route = (typeof ROUTES)[number]

interface StartOptions {
  session: RequestHandler
  // Whether the description route is offered at all.
  describe: boolean
  // Whether to ask the visitor which route they want after "Start now".
  choice: boolean
}

// Whether the visitor is asked how they want to start. Only when there is a
// description route to choose.
export function asksHowToStart({ describe, choice }: Pick<StartOptions, 'describe' | 'choice'>): boolean {
  return describe && choice
}

// Where the back link on the first page of each route goes.
export function startPage(options: Pick<StartOptions, 'describe' | 'choice'>): string {
  return asksHowToStart(options) ? HOW_TO_START : '/'
}

function chosen(req: Request): Route | undefined {
  const value = (req.body as Record<string, unknown> | undefined)?.route
  return ROUTES.find(route => route === value)
}

export function startRoutes({ session, describe, choice }: StartOptions): Router {
  const router = express.Router()
  const asking = asksHowToStart({ describe, choice })
  const firstPage: Record<Route, string> = { questions: FIRST_QUESTION, describe: describe ? DESCRIBE : FIRST_QUESTION }

  // Answers from an earlier visit are deleted first, so they are not shown
  // to the next person who uses the same browser.
  function startAgain(next: string): RequestHandler[] {
    return [
      session,
      async (req, res) => {
        await req.session.clear()
        res.redirect(next)
      },
    ]
  }
  router.get('/start', startAgain(asking ? HOW_TO_START : FIRST_QUESTION))
  router.get('/start/describe', startAgain(firstPage.describe))

  // How do you want to tell us about your business?

  if (!asking) {
    router.all(HOW_TO_START, (req, res) => {
      res.redirect(FIRST_QUESTION)
    })
    return router
  }

  router.use(HOW_TO_START, session, express.urlencoded({ extended: false }))

  // Shows the route already taken, for a visitor who comes back with the
  // back link. Nothing is saved until they answer the first page of it.
  function current(req: Request): Route | undefined {
    const { answers } = req.session
    if (answers.route === 'describe') return 'describe'
    return answers.companySearch ? 'questions' : undefined
  }

  router.get(HOW_TO_START, (req, res) => {
    res.render('pages/start/howToStart', { backLink: '/', value: current(req) })
  })

  router.post(HOW_TO_START, (req, res) => {
    const route = chosen(req)

    if (!route) {
      return res.status(400).render('pages/start/howToStart', {
        backLink: '/',
        error: { text: 'Select how you want to tell us about your business', href: '#route' },
      })
    }

    // Counted in the logs, for research into which route people choose.
    // Nothing the visitor typed is written.
    log.info(`How to start: ${route}`)
    return res.redirect(firstPage[route])
  })

  return router
}
