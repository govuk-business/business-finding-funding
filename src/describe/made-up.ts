import { AMOUNT_BANDS } from '../funding/match'
import type { Interpretation, Interpreter, Reading } from './interpreter'

// Stands in for the AI step when the app runs locally, so the pages can be
// built and tried without a key. It only looks for a few key words and
// figures. It is not a guide to what the real AI step will understand.

const SECTORS: Array<[RegExp, string]> = [
  [/\b(bakery|cafe|restaurant|pub|hotel|catering)\b/, 'hospitality'],
  [/\b(manufactur\w*|factory)\b/, 'manufacturing'],
  [/\b(software|tech|technology)\b/, 'technology'],
  [/\b(farm\w*|agricultur\w*)\b/, 'agriculture'],
  [/\b(builders?|construction)\b/, 'construction'],
  [/\b(shop|retail\w*)\b/, 'wholesale-retail']
]

const PURPOSES: Array<[RegExp, string]> = [
  [/\b(research|innovat\w*)\b/, 'research-innovation'],
  [/\bnew (product|service)s?\b/, 'new-product'],
  [/\b(export\w*|overseas)\b/, 'export'],
  [/\b(hire|hiring|recruit\w*|take on|apprentices?|more staff)\b/, 'hire-staff'],
  [/\bcash ?flow\b/, 'cash-flow'],
  [/\b(equipment|machine\w*|oven|van|vehicles?|tools)\b/, 'equipment'],
  [/\b(premises|relocat\w*)\b/, 'premises'],
  [/\b(energy|solar|insulation)\b/, 'energy'],
  [/\b(start(ing)? (a|my|our) business|start-?up)\b/, 'start-business'],
  [/\b(training|train (our|my) staff)\b/, 'train-staff']
]

const POSTCODE = /\b[a-z]{1,2}[0-9][a-z0-9]? ?[0-9][a-z]{2}\b/

function matching (text: string, words: Array<[RegExp, string]>): string[] {
  return words.filter(([pattern]) => pattern.test(text)).map(([, value]) => value)
}

// Figures such as £40,000, £40k or £1.5 million, as the bands they fall in.
function amounts (text: string): string[] {
  const bands = new Set<string>()

  for (const [, figure, unit] of text.matchAll(/£\s?([\d,]+(?:\.\d+)?)\s?(k|thousand|m|million)?\b/g)) {
    const pounds = Number(figure.replace(/,/g, '')) * (unit === undefined ? 1 : unit.startsWith('m') ? 1_000_000 : 1_000)
    const band = Object.keys(AMOUNT_BANDS).find((key) => pounds >= AMOUNT_BANDS[key][0] && pounds <= AMOUNT_BANDS[key][1])
    if (band) bands.add(band)
  }
  return [...bands]
}

export class MadeUpInterpreter implements Interpreter {
  readonly madeUp = true

  async interpret (description: string): Promise<Interpretation> {
    const text = description.toLowerCase()
    const reading: Reading = {}

    const sectors = matching(text, SECTORS).slice(0, 3)
    const purposes = matching(text, PURPOSES)
    const needed = amounts(text)

    if (sectors.length) reading.sectors = sectors
    if (purposes.length) reading.purposes = purposes
    if (needed.length) reading.amounts = needed

    if (/\bno (deadline|fixed date|rush)\b/.test(text)) reading.timeframe = 'no-fixed-date'
    else if (/\b(urgent\w*|as soon as possible|next month)\b/.test(text)) reading.timeframe = 'less-than-1-month'

    if (/\b(cannot|can't|could not|couldn't) (afford|contribute|pay)\b/.test(text)) reading.matchFunding = 'no'
    else if (/\b(own money|contribute|match funding|part of the costs?)\b/.test(text)) reading.matchFunding = 'yes'

    if (/\b(no|not|don't want|do not want) (\w+ ){0,3}investors?\b/.test(text)) reading.equity = 'no'
    else if (/\binvestors?\b/.test(text)) reading.equity = 'yes'

    const postcode = POSTCODE.exec(text)
    if (postcode) reading.postcode = postcode[0]

    return { understood: sectors.length + purposes.length + needed.length > 0, reading }
  }
}
