import express, { type Request, type RequestHandler, type Router } from 'express'
import type { Answers } from '../journey/answers'
import { DESCRIBE, nextPath, tidy } from '../journey/steps'
import { normalisePostcode, type Area, type PostcodeLookup } from '../postcodes'
import { checkedAnswers, type Interpretation, type Interpreter } from './interpreter'

interface DescribeOptions {
  interpreter: Interpreter
  postcodes: PostcodeLookup
  session: RequestHandler
}

export const MAX_DESCRIPTION_LENGTH = 1200

// The page where a visitor describes their business in their own words,
// instead of answering each question. The AI step fills in the answers it
// can, and the normal question pages then ask for anything still missing.
//
// The visitor's description is never written to the logs.
export function describeRoutes ({ interpreter, postcodes, session }: DescribeOptions): Router {
  const router = express.Router()

  router.use(DESCRIBE, session, express.urlencoded({ extended: false }))

  function page (value: string | undefined, error?: string): object {
    return {
      backLink: '/',
      maxLength: MAX_DESCRIPTION_LENGTH,
      madeUp: interpreter.madeUp,
      value,
      error: error && { text: error, href: '#description' }
    }
  }

  // A postcode in the description is looked up like any other. If that
  // fails, the postcode page asks for it.
  async function findArea (postcode: unknown): Promise<Area | undefined> {
    const normalised = typeof postcode === 'string' ? normalisePostcode(postcode) : undefined
    if (!normalised) return undefined

    try {
      return await postcodes.find(normalised)
    } catch (err) {
      console.error('The postcode in a description could not be looked up:', (err as Error).message)
      return undefined
    }
  }

  router.get(DESCRIBE, (req, res) => {
    res.render('describe/description', page(req.session.answers.description))
  })

  router.post(DESCRIBE, async (req: Request, res) => {
    const submitted = (req.body as Record<string, unknown> | undefined)?.description
    // Browsers send line breaks as two characters, but count them as one.
    const value = typeof submitted === 'string' ? submitted.replace(/\r\n/g, '\n').trim() : ''
    let error

    if (!value) error = 'Enter a description of your business and what you need funding for'
    else if (value.length > MAX_DESCRIPTION_LENGTH) error = `Description must be ${MAX_DESCRIPTION_LENGTH.toLocaleString('en-GB')} characters or fewer`

    if (error) return res.status(400).render('describe/description', page(value, error))

    let interpretation: Interpretation

    try {
      interpretation = await interpreter.interpret(value, new Date().toISOString().slice(0, 10))
    } catch (err) {
      // The normal question pages take over. A new description means the
      // earlier answers need giving again, as with a different company.
      console.error('The AI step could not read a description:', (err as Error).message)
      await req.session.save({ route: 'describe', description: value })
      return res.status(503).render('describe/not-read', { backLink: DESCRIBE, next: nextPath(req.session.answers) })
    }

    if (!interpretation.understood) {
      return res.status(400).render('describe/description', page(value, 'We could not work out what your business needs. Add more detail, such as what your business does and what the money is for'))
    }

    const answers: Answers = { route: 'describe', description: value, ...checkedAnswers(interpretation.reading) }
    const area = await findArea(interpretation.reading.postcode)
    if (area) Object.assign(answers, { area, areaConfirmed: false })

    await req.session.save(tidy(answers))
    res.redirect(nextPath(req.session.answers))
  })

  return router
}
