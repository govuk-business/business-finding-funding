import type { LogFormat } from '../logger'

export interface Config {
  port: number
  // What was deployed, shown at /health and /info. The container image sets
  // them. "local" when the app is run any other way.
  buildNumber: string
  gitRef: string
  branchName: string
  production: boolean
  sitePassword?: string
  sessionSecret?: string
  companiesHouseApiKey?: string
  notifyApiKey?: string
  notifyResultsTemplateId?: string
  serviceUrl?: string
  fundingApiUrl?: string
  fundingApiToken?: string
  redisUrl?: string
  anthropicApiKey?: string
  anthropicModel?: string
  describeMaxQuestions: number
  describeMaxCallsPerHour: number
  startChoice: boolean
  logFormat: LogFormat
}

const DESCRIBE_MAX_QUESTIONS = 3
const DESCRIBE_MAX_CALLS_PER_HOUR = 300

// A whole number of 0 or more, or the default if it is missing or not one.
function count(value: string | undefined, fallback: number): number {
  return value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : fallback
}

// "json" or "text" as asked for, or JSON in production and text otherwise.
function logFormat(env: NodeJS.ProcessEnv): LogFormat {
  const asked = env.LOG_FORMAT?.trim()
  if (asked === 'json' || asked === 'text') return asked
  return env.NODE_ENV === 'production' ? 'json' : 'text'
}

// All settings come from environment variables, read in one place, so the
// app can move between hosting platforms without code changes.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT) || 3000,
    buildNumber: env.BUILD_NUMBER?.trim() || 'local',
    gitRef: env.GIT_REF?.trim() || 'local',
    branchName: env.GIT_BRANCH?.trim() || 'local',
    production: env.NODE_ENV === 'production',
    sitePassword: env.SITE_PASSWORD || undefined,
    sessionSecret: env.SESSION_SECRET || undefined,
    companiesHouseApiKey: env.COMPANIES_HOUSE_API_KEY || undefined,
    notifyApiKey: env.NOTIFY_API_KEY || undefined,
    notifyResultsTemplateId: env.NOTIFY_RESULTS_TEMPLATE_ID || undefined,
    // Without a trailing slash, for example https://www.example.gov.uk
    serviceUrl: env.SERVICE_URL?.replace(/\/+$/, '') || undefined,
    // The funding data API, without a trailing slash. Leave out to use the
    // data file in this repository.
    fundingApiUrl: env.FUNDING_API_URL?.replace(/\/+$/, '') || undefined,
    // The token the funding data API needs before it will send the schemes.
    fundingApiToken: env.FUNDING_API_TOKEN || undefined,
    // Where visitors' answers are kept. Heroku Redis sets it.
    redisUrl: env.REDIS_URL || undefined,
    // For the AI step that reads a visitor's description of their business.
    // Without the key, that route is not offered in production. The model
    // is the one in server/data/interpreter/anthropic.ts unless another is named.
    anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
    anthropicModel: env.ANTHROPIC_MODEL?.trim() || undefined,
    // The most follow-up questions the AI step may ask a visitor who has
    // described their business in their own words. 0 turns them off.
    describeMaxQuestions: count(env.DESCRIBE_MAX_QUESTIONS, DESCRIBE_MAX_QUESTIONS),
    // The most calls to the AI step in an hour, for all visitors together,
    // so that a mistake or misuse cannot run up cost.
    describeMaxCallsPerHour: count(env.DESCRIBE_MAX_CALLS_PER_HOUR, DESCRIBE_MAX_CALLS_PER_HOUR),
    // "true" asks visitors, after "Start now", whether to answer the
    // questions or describe their business, instead of offering the
    // description route as a link on the start page. For comparing the two
    // in user research. Only used when the description route is offered.
    startChoice: env.START_CHOICE?.trim() === 'true',
    // How logs are written: "json" (one JSON object to a line, for a log
    // service to search) or "text". JSON in production unless set.
    logFormat: logFormat(env),
  }
}
