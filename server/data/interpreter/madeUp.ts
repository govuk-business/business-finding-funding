import { AMOUNT_BANDS } from '../../routes/funding/match'
import type { Conversation, Interpretation, Interpreter, Reading } from './interpreter'

// Stands in for the AI step when the app runs locally, so the pages can be
// built and tried without a key. It only looks for a few key words and
// figures, and asks set follow-up questions. It is not a guide to what the
// real AI step will understand or ask.

const SECTORS: Array<[RegExp, string]> = [
  [/\b(bakery|cafe|restaurant|pub|hotel|catering)\b/, 'hospitality'],
  [/\b(manufactur\w*|factory)\b/, 'manufacturing'],
  [/\b(software|tech|technology)\b/, 'technology'],
  [/\b(farm\w*|agricultur\w*)\b/, 'agriculture'],
  [/\b(builders?|construction)\b/, 'construction'],
  [/\b(shop|retail\w*)\b/, 'wholesale-retail'],
]

const PURPOSES: Array<[RegExp, string]> = [
  [/\b(research|innovat\w*)\b/, 'research-innovation'],
  [/\bnew (product|service)s?\b/, 'new-product'],
  [/\b(export\w*|overseas)\b/, 'export'],
  [/\b(hire|hiring|recruit\w*|take on|taking on|apprentices?|more staff)\b/, 'hire-staff'],
  [/\bcash ?flow\b/, 'cash-flow'],
  [/\b(equipment|machine\w*|oven|van|vehicles?|tools)\b/, 'equipment'],
  [/\b(premises|relocat\w*)\b/, 'premises'],
  [/\b(energy|solar|insulation)\b/, 'energy'],
  [/\b(start(ing)? (a|my|our) business|start-?up)\b/, 'start-business'],
  [/\b(training|train (our|my) staff)\b/, 'train-staff'],
]

const POSTCODE = /\b[a-z]{1,2}[0-9][a-z0-9]? ?[0-9][a-z]{2}\b/

// A few phrases that suggest the person may harm themselves, so the page
// saying where to get help can be tried.
const DISTRESS = /\b(end(ing)? (it all|my life)|kill(ing)? myself|suicid\w*|harm(ing)? myself|can(not|'t) go on)\b/

// The follow-up questions, in the order they are asked.
const QUESTIONS: Array<[keyof Reading, string]> = [
  [
    'purposes',
    'What would you spend the money on? For example, taking on staff, new equipment or developing a product.',
  ],
  ['amounts', 'Roughly how much money do you need?'],
  ['timeframe', 'In how many months do you need the funding?'],
  ['matchFunding', 'Could your business pay part of the costs itself?'],
  ['equity', 'Are you open to investors taking a share of your business?'],
  ['sectors', 'What does your business do?'],
]

function matching(text: string, words: Array<[RegExp, string]>): string[] {
  return words.filter(([pattern]) => pattern.test(text)).map(([, value]) => value)
}

// What a figure is multiplied by for its unit: "k", "thousand" and "grand",
// or "m" and "million".
function multiplier(unit: string | undefined): number {
  if (unit === undefined) return 1
  return unit.startsWith('m') ? 1_000_000 : 1_000
}

// Figures such as £40,000, £40k or £1.5 million, as the bands they fall in.
// In a reply to the question about money, the pound sign can be left out.
function amounts(text: string, poundSign = '£'): string[] {
  const bands = new Set<string>()

  for (const [, figure, unit] of text.matchAll(
    new RegExp(`${poundSign}\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s?(k|thousand|grand|m|million)?\\b`, 'g'),
  )) {
    const pounds = Number(figure.replace(/,/g, '')) * multiplier(unit)
    const band = Object.keys(AMOUNT_BANDS).find(key => pounds >= AMOUNT_BANDS[key][0] && pounds <= AMOUNT_BANDS[key][1])
    if (band) bands.add(band)
  }
  return [...bands]
}

function timeframe(text: string): string | undefined {
  if (/\bno (deadline|fixed date|rush)\b/.test(text)) return 'no-fixed-date'
  if (/\b(urgent\w*|as soon as possible|next month|\d+ weeks?)\b/.test(text)) return 'less-than-1-month'

  const months = /\b(\d+) months?\b/.exec(text)
  if (!months) return undefined
  if (Number(months[1]) <= 3) return '1-to-3-months'
  return Number(months[1]) <= 6 ? '4-to-6-months' : 'over-6-months'
}

function yesOrNo(reply: string): string | undefined {
  if (/\b(not sure|do not know|don't know|maybe)\b/.test(reply)) return 'not-sure'
  if (/^(no|not)\b/.test(reply)) return 'no'
  return /^(yes|yeah)\b/.test(reply) ? 'yes' : undefined
}

export default class MadeUpInterpreter implements Interpreter {
  readonly madeUp = true

  async interpret({ description, exchanges }: Conversation): Promise<Interpretation> {
    const text = [description, ...exchanges.map(({ reply }) => reply)].join(' ').toLowerCase()
    const reading: Reading = {}

    const sectors = matching(text, SECTORS).slice(0, 3)
    const purposes = matching(text, PURPOSES)
    const needed = amounts(text)
    const when = timeframe(text)

    if (sectors.length) reading.sectors = sectors
    if (purposes.length) reading.purposes = purposes
    if (needed.length) reading.amounts = needed
    if (when) reading.timeframe = when

    if (/\b(cannot|can't|could not|couldn't) (afford|contribute|pay)\b/.test(text)) reading.matchFunding = 'no'
    else if (/\b(own money|contribute|match funding|part of the costs?)\b/.test(text)) reading.matchFunding = 'yes'

    if (/\b(no|not|don't want|do not want) (\w+ ){0,3}investors?\b/.test(text)) reading.equity = 'no'
    else if (/\binvestors?\b/.test(text)) reading.equity = 'yes'

    const [postcode] = POSTCODE.exec(text) ?? []
    if (postcode) reading.postcode = postcode

    // A reply to one of the set questions can be read more simply.
    for (const { question, reply } of exchanges) {
      const about = QUESTIONS.find(([, wording]) => wording === question)?.[0]
      const words = reply.trim().toLowerCase()

      if (about === 'amounts' && !reading.amounts) {
        const bands = amounts(words, '')
        if (bands.length) reading.amounts = bands
      }
      if ((about === 'matchFunding' || about === 'equity') && !reading[about]) {
        const answer = yesOrNo(words)
        if (answer) reading[about] = answer
      }
    }

    // Asks about the first thing still missing, and never the same thing
    // twice. Being open to investors only matters if the business cannot
    // cover part of the costs.
    const next = QUESTIONS.find(
      ([about, wording]) =>
        reading[about] === undefined &&
        !exchanges.some(({ question }) => question === wording) &&
        (about !== 'equity' || reading.matchFunding === 'no' || reading.matchFunding === 'not-sure'),
    )

    return {
      understood: Boolean(reading.sectors ?? reading.purposes ?? reading.amounts),
      reading,
      ...(next && { nextQuestion: { about: [next[0]], question: next[1] } }),
      ...(DISTRESS.test(text) && { distress: true }),
    }
  }
}
