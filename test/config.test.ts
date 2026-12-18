import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadConfig } from '../server/config'

test('config uses defaults when nothing is set', () => {
  assert.deepEqual(loadConfig({}), {
    port: 3000,
    buildNumber: 'local',
    gitRef: 'local',
    branchName: 'local',
    production: false,
    sitePassword: undefined,
    sessionSecret: undefined,
    companiesHouseApiKey: undefined,
    notifyApiKey: undefined,
    notifyResultsTemplateId: undefined,
    serviceUrl: undefined,
    fundingApiUrl: undefined,
    fundingApiToken: undefined,
    redisUrl: undefined,
    anthropicApiKey: undefined,
    anthropicModel: undefined,
    describeMaxQuestions: 3,
    describeMaxCallsPerHour: 300,
    startChoice: false,
    logFormat: 'text',
  })
})

test('config reads settings from the environment', () => {
  assert.deepEqual(
    loadConfig({
      PORT: '8080',
      BUILD_NUMBER: '123',
      GIT_REF: 'abc123',
      GIT_BRANCH: 'main',
      NODE_ENV: 'production',
      SITE_PASSWORD: 'secret',
      SESSION_SECRET: 'session',
      COMPANIES_HOUSE_API_KEY: 'key',
      NOTIFY_API_KEY: 'notify-key',
      NOTIFY_RESULTS_TEMPLATE_ID: 'template',
      SERVICE_URL: 'https://www.example.gov.uk/',
      FUNDING_API_URL: 'https://funding-api.example.gov.uk/',
      FUNDING_API_TOKEN: 'funding-token',
      REDIS_URL: 'rediss://user:secret@redis.example.com:6380',
      ANTHROPIC_API_KEY: 'anthropic-key',
      ANTHROPIC_MODEL: ' claude-haiku-5-5 ',
      DESCRIBE_MAX_QUESTIONS: '5',
      DESCRIBE_MAX_CALLS_PER_HOUR: '50',
      START_CHOICE: 'true',
      LOG_FORMAT: 'json',
    }),
    {
      port: 8080,
      buildNumber: '123',
      gitRef: 'abc123',
      branchName: 'main',
      production: true,
      sitePassword: 'secret',
      sessionSecret: 'session',
      companiesHouseApiKey: 'key',
      notifyApiKey: 'notify-key',
      notifyResultsTemplateId: 'template',
      serviceUrl: 'https://www.example.gov.uk',
      fundingApiUrl: 'https://funding-api.example.gov.uk',
      fundingApiToken: 'funding-token',
      redisUrl: 'rediss://user:secret@redis.example.com:6380',
      anthropicApiKey: 'anthropic-key',
      anthropicModel: 'claude-haiku-5-5',
      describeMaxQuestions: 5,
      describeMaxCallsPerHour: 50,
      startChoice: true,
      logFormat: 'json',
    },
  )
})

test('the most follow-up questions is a whole number, or 3 if it is not', () => {
  assert.equal(loadConfig({ DESCRIBE_MAX_QUESTIONS: '0' }).describeMaxQuestions, 0)
  assert.equal(loadConfig({ DESCRIBE_MAX_QUESTIONS: ' 2 ' }).describeMaxQuestions, 2)

  for (const value of ['', 'three', '-1', '1.5']) {
    assert.equal(loadConfig({ DESCRIBE_MAX_QUESTIONS: value }).describeMaxQuestions, 3, value)
  }
})

test('empty settings count as not set', () => {
  const config = loadConfig({
    SITE_PASSWORD: '',
    SESSION_SECRET: '',
    COMPANIES_HOUSE_API_KEY: '',
    NOTIFY_API_KEY: '',
    SERVICE_URL: '',
    FUNDING_API_URL: '',
    FUNDING_API_TOKEN: '',
    REDIS_URL: '',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: ' ',
  })

  assert.equal(config.sitePassword, undefined)
  assert.equal(config.sessionSecret, undefined)
  assert.equal(config.companiesHouseApiKey, undefined)
  assert.equal(config.notifyApiKey, undefined)
  assert.equal(config.serviceUrl, undefined)
  assert.equal(config.fundingApiUrl, undefined)
  assert.equal(config.fundingApiToken, undefined)
  assert.equal(config.redisUrl, undefined)
  assert.equal(config.anthropicApiKey, undefined)
  assert.equal(config.anthropicModel, undefined)
})
