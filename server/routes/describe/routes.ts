import { createHash } from 'node:crypto'
import express, { type Request, type RequestHandler, type Response, type Router } from 'express'
import type { Answers } from '../journey/answers'
import { DESCRIBE, nextPath, tidy } from '../journey/steps'
import { loggable, LoggableError } from '../../utils/loggable'
import { normalisePostcode, type Area, type PostcodeLookup } from '../../data/postcodes'
import {
  checkedAnswers,
  checkedInterpretation,
  usableQuestion,
  type Conversation,
  type Exchange,
  type Interpretation,
  type Interpreter,
} from '../../data/interpreter/interpreter'
import { log } from '../../../logger'

interface DescribeOptions {
  interpreter: Interpreter
  postcodes: PostcodeLookup
  session: RequestHandler
  // Where the back link on the description page goes.
  startPage?: string
  // The most follow-up questions to ask. 0 turns them off.
  maxQuestions: number
}

const QUESTION = `${DESCRIBE}/question`
const SUPPORT = `${DESCRIBE}/support`

export const MAX_DESCRIPTION_LENGTH = 1200
export const MAX_REPLY_LENGTH = 500

// Characters that are not part of anything a person types: control
// characters other than line breaks and tabs, and the hidden characters that
// change the direction text is shown in.
// eslint-disable-next-line no-control-regex
const NOT_TYPED = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

// What the visitor typed in a field, tidied before it is checked, kept or
// sent to the AI step. Browsers send line breaks as two characters, but
// count them as one.
function text(req: Request, name: string): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[name]
  return typeof value === 'string' ? value.toWellFormed().replace(/\r\n/g, '\n').replace(NOT_TYPED, '').trim() : ''
}

// These forms have one or two fields and a little text, so anything much
// bigger is refused before it is read.
const FORM = { extended: false, limit: '20kb', parameterLimit: 10 }

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

// The follow-up question waiting for a reply, if there is one.
function waiting(answers: Answers): string | undefined {
  const last = answers.followUps?.at(-1)
  return last && last.reply === undefined ? last.question : undefined
}

// Says which follow-up question a page is showing: how many have been asked,
// and the wording of this one. The form sends it back, so a reply typed on
// a page showing an earlier question, for example in another tab, is not
// read as the reply to the question that is waiting now.
function shownAs(answers: Answers): string | undefined {
  const question = waiting(answers)
  return (
    question &&
    createHash('sha256')
      .update(`${answers.followUps?.length ?? 0}\n${question}`)
      .digest('hex')
      .slice(0, 16)
  )
}

// The pages where a visitor describes their business in their own words,
// instead of answering each question. The AI step fills in the answers it
// can, and may ask a few follow-up questions. The normal question pages
// then ask for anything still missing.
//
// The visitor's description and replies are never written to the logs. When
// something fails, only a message written to be logged is used (see
// server/utils/loggable.ts), because any other error's message could quote them.
export function describeRoutes({
  interpreter,
  postcodes,
  session,
  startPage = '/',
  maxQuestions,
}: DescribeOptions): Router {
  const router = express.Router()

  router.use(DESCRIBE, session, express.urlencoded(FORM))

  function descriptionPage(value: string | undefined, error?: string): object {
    return {
      backLink: startPage,
      maxLength: MAX_DESCRIPTION_LENGTH,
      madeUp: interpreter.madeUp,
      value,
      error: error && { text: error, href: '#description' },
    }
  }

  function questionPage(answers: Answers, value?: string, error?: string): object {
    return {
      backLink: DESCRIBE,
      maxLength: MAX_REPLY_LENGTH,
      madeUp: interpreter.madeUp,
      question: waiting(answers),
      asked: shownAs(answers),
      value,
      error: error && { text: error, href: '#reply' },
    }
  }

  // Calls the AI step, unless this visitor has used it too often. That is
  // handled like any other failure of it.
  async function interpret(res: Response, conversation: Conversation): Promise<Interpretation> {
    if (!res.locals.mayUseAi()) throw new LoggableError('One visitor has reached the limit of calls to the AI step')
    return checkedInterpretation(await interpreter.interpret(conversation))
  }

  // A postcode in the description or a reply is looked up like any other.
  // If that fails, the postcode page asks for it.
  async function findArea(postcode: unknown): Promise<Area | undefined> {
    const normalised = typeof postcode === 'string' ? normalisePostcode(postcode) : undefined
    if (!normalised) return undefined

    try {
      return await postcodes.find(normalised)
    } catch (err) {
      log.error(`A postcode the visitor wrote could not be looked up: ${loggable(err)}`)
      return undefined
    }
  }

  // Saves what has been read so far, then asks the AI step's next question
  // if it can be used and the limit has not been reached. Otherwise the
  // normal pages ask for whatever is missing.
  //
  // If the visitor may be in distress, the page saying where to get help is
  // shown first, once for each description.
  async function carryOn(req: Request, res: Response, read: Answers, interpretation: Interpretation): Promise<void> {
    const answers = tidy(read)
    const asked = answers.followUps ?? []
    const question = asked.length < maxQuestions ? usableQuestion(interpretation.nextQuestion, answers) : undefined
    const support = interpretation.distress === true && answers.supportShown !== true

    await req.session.save({
      ...answers,
      ...(question && { followUps: [...asked, { question }] }),
      ...(support && { supportShown: true }),
    })
    res.redirect(support ? SUPPORT : afterSupport(req.session.answers))
  }

  // Where the visitor goes on to: a follow-up question that is waiting, or
  // the first normal page that still needs an answer.
  function afterSupport(answers: Answers): string {
    return waiting(answers) ? QUESTION : nextPath(answers)
  }

  // The normal question pages take over if the AI step fails.
  function notRead(res: Response, what: string, err: unknown, answers: Answers): void {
    log.error(`The AI step could not read ${what}: ${loggable(err)}`)
    res.status(503).render('pages/describe/notRead', { backLink: DESCRIBE, what, next: nextPath(answers) })
  }

  // Tell us about your business and what you need funding for

  router.get(DESCRIBE, (req, res) => {
    res.render('pages/describe/description', descriptionPage(req.session.answers.description))
  })

  router.post(DESCRIBE, async (req, res) => {
    const value = text(req, 'description')
    let error

    if (!value) error = 'Enter a description of your business and what you need funding for'
    else if (value.length > MAX_DESCRIPTION_LENGTH)
      error = `Description must be ${MAX_DESCRIPTION_LENGTH.toLocaleString('en-GB')} characters or fewer`

    if (error) return res.status(400).render('pages/describe/description', descriptionPage(value, error))

    let interpretation: Interpretation

    try {
      interpretation = await interpret(res, { description: value, exchanges: [], today: today() })
    } catch (err) {
      // A new description means the earlier answers need giving again, as
      // with a different company.
      await req.session.save({ route: 'describe', description: value })
      return notRead(res, 'your description', err, req.session.answers)
    }

    if (!interpretation.understood) {
      // Someone who may be in distress is not told their text was not good
      // enough. They are shown where to get help, and can try again.
      if (interpretation.distress)
        return res.render('pages/describe/support', { backLink: DESCRIBE, next: DESCRIBE, again: true })

      return res
        .status(400)
        .render(
          'pages/describe/description',
          descriptionPage(
            value,
            'We could not work out what your business needs. Add more detail, such as what your business does and what the money is for',
          ),
        )
    }

    const answers: Answers = { route: 'describe', description: value, ...checkedAnswers(interpretation.reading) }
    const area = await findArea(interpretation.reading.postcode)
    if (area) Object.assign(answers, { area, areaConfirmed: false })

    return carryOn(req, res, answers, interpretation)
  })

  // Where to get help. The page is written by the service, not the AI step.

  router.get(SUPPORT, (req, res) => {
    const { answers } = req.session
    res.render('pages/describe/support', {
      backLink: DESCRIBE,
      next: answers.route === 'describe' ? afterSupport(answers) : DESCRIBE,
    })
  })

  // A follow-up question from the AI step

  router.get(QUESTION, (req, res) => {
    const { answers } = req.session
    const question = waiting(answers)

    if (!question) return res.redirect(answers.route === 'describe' ? nextPath(answers) : DESCRIBE)
    return res.render('pages/describe/question', questionPage(answers))
  })

  router.post(QUESTION, async (req, res) => {
    const { answers } = req.session
    const question = waiting(answers)

    if (!question) return res.redirect(answers.route === 'describe' ? nextPath(answers) : DESCRIBE)

    // A page showing an earlier question does not answer or skip this one.
    // The visitor is shown the question that is waiting.
    if (text(req, 'asked') !== shownAs(answers)) return res.redirect(QUESTION)

    const answered = (answers.followUps ?? []).slice(0, -1)

    // Skipping a question ends the follow-up questions, because the AI step
    // is only asked again when there is a reply to read.
    if (text(req, 'skip')) {
      await req.session.save({ ...answers, followUps: answered })
      return res.redirect(nextPath(req.session.answers))
    }

    const reply = text(req, 'reply')
    let error

    if (!reply) error = 'Enter an answer, or skip this question'
    else if (reply.length > MAX_REPLY_LENGTH)
      error = `Answer must be ${MAX_REPLY_LENGTH.toLocaleString('en-GB')} characters or fewer`

    if (error) return res.status(400).render('pages/describe/question', questionPage(answers, reply, error))

    const followUps = [...answered, { question, reply }]
    const exchanges: Exchange[] = followUps.map(item => ({ question: item.question, reply: item.reply ?? '' }))
    let interpretation: Interpretation

    try {
      interpretation = await interpret(res, { description: answers.description ?? '', exchanges, today: today() })
    } catch (err) {
      await req.session.save({ ...answers, followUps })
      return notRead(res, 'your answer', err, req.session.answers)
    }

    if (!interpretation.understood) {
      if (interpretation.distress)
        return res.render('pages/describe/support', { backLink: QUESTION, next: QUESTION, again: true })

      return res
        .status(400)
        .render(
          'pages/describe/question',
          questionPage(answers, reply, 'We could not work out your answer. Say it another way, or skip this question'),
        )
    }

    // The AI step reads everything again each time. An answer it gives this
    // time replaces the one it gave before. An answer it leaves out, or
    // that fails the checks, keeps its earlier value, so a reply cannot
    // remove something the visitor has already said.
    const read: Answers = { ...answers, ...checkedAnswers(interpretation.reading), followUps }
    const area = read.area ? undefined : await findArea(interpretation.reading.postcode)
    if (area) Object.assign(read, { area, areaConfirmed: false })

    return carryOn(req, res, read, interpretation)
  })

  return router
}
