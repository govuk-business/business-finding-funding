import type { Config } from '../config'
import { MemoryAccessLinks, redisAccessLinks, type AccessLinks } from '../data/accessLinks'
import {
  CompaniesHouseApi,
  FakeCompaniesHouse,
  missingCompaniesHouse,
  type CompaniesHouse,
} from '../data/companiesHouse'
import { fileFunding, FundingApi, type FundingSource } from '../data/funding/source'
import { AnthropicInterpreter } from '../data/interpreter/anthropic'
import type { Interpreter } from '../data/interpreter/interpreter'
import limited from '../data/interpreter/limit'
import MadeUpInterpreter from '../data/interpreter/madeUp'
import { FakeNotify, missingNotify, NotifyApi, type Notify } from '../data/notify'
import { PostcodesIo, type PostcodeLookup } from '../data/postcodes'
import { MemoryStore, redisStore, type SessionStore } from '../data/sessionStore'
import { log } from '../../logger'

export interface Services {
  companiesHouse: CompaniesHouse
  postcodes: PostcodeLookup
  funding: FundingSource
  notify: Notify
  // Undefined in production if REDIS_URL is not set.
  sessions?: SessionStore
  // Undefined in the same case.
  accessLinks?: AccessLinks
  // The AI step for describing a business in your own words. That route is
  // not offered without it.
  interpreter?: Interpreter
}

// Uses made-up Companies House data, and does not send emails, when running
// locally without API keys. Reads the funding schemes from the funding data
// API when FUNDING_API_URL is set, sending FUNDING_API_TOKEN if there is
// one, and from the data file otherwise. Keeps
// answers in memory when running locally without Redis. Reads descriptions
// of a business with Anthropic's API when ANTHROPIC_API_KEY is set. Without
// it, uses a made-up AI step when running locally, and does not offer that
// route in production.
export function createServices(config: Config): Services {
  let companiesHouse: CompaniesHouse

  if (config.companiesHouseApiKey) {
    companiesHouse = new CompaniesHouseApi(config.companiesHouseApiKey)
  } else if (config.production) {
    companiesHouse = missingCompaniesHouse
  } else {
    log.warn('COMPANIES_HOUSE_API_KEY is not set, so made-up companies will be used')
    companiesHouse = new FakeCompaniesHouse()
  }

  let notify: Notify

  if (config.notifyApiKey) {
    notify = new NotifyApi(config.notifyApiKey)
  } else if (config.production) {
    notify = missingNotify
  } else {
    log.warn('NOTIFY_API_KEY is not set, so emails will not be sent')
    notify = new FakeNotify(true)
  }

  const funding = config.fundingApiUrl ? new FundingApi(config.fundingApiUrl, config.fundingApiToken) : fileFunding()

  let sessions: SessionStore | undefined
  let accessLinks: AccessLinks | undefined

  if (config.redisUrl) {
    sessions = redisStore(config.redisUrl)
    accessLinks = redisAccessLinks(config.redisUrl)
  } else if (!config.production) {
    log.warn('REDIS_URL is not set, so answers will be kept in memory and lost when the app restarts')
    sessions = new MemoryStore()
    accessLinks = new MemoryAccessLinks()
  }

  let interpreter: Interpreter | undefined

  if (config.anthropicApiKey) {
    interpreter = limited(
      new AnthropicInterpreter({ apiKey: config.anthropicApiKey, model: config.anthropicModel }),
      config.describeMaxCallsPerHour,
    )
  } else if (!config.production) {
    log.warn(
      'ANTHROPIC_API_KEY is not set, so describing a business in your own words uses a made-up AI step, which only looks for key words',
    )
    interpreter = new MadeUpInterpreter()
  }

  return { companiesHouse, postcodes: new PostcodesIo(), funding, notify, sessions, accessLinks, interpreter }
}
