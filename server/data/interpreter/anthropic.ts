import Anthropic from '@anthropic-ai/sdk'
import { LoggableError } from '../../utils/loggable'
import type { Conversation, Interpretation, Interpreter } from './interpreter'
import { conversationText, INSTRUCTIONS, REPLY_FORMAT } from './prompt'
import { log } from '../../../logger'

// The AI step, using a model from Anthropic's API.
//
// One call is made each time the visitor submits their description or a
// reply. Each call is complete in itself: it sends the instructions, today's
// date and everything the visitor has written on these pages. Nothing else
// about the visitor is sent, and nothing they wrote is logged.

export const DEFAULT_MODEL = 'claude-opus-5-5'

// The visitor is waiting for the next page, and Heroku ends a request after
// 30 seconds. Each attempt is given 12 seconds and one more is made if it
// fails. The whole call, including any wait the API asks for before the
// second attempt, is stopped after 20 seconds, which leaves time for the
// postcode look-up and saving the answers.
const TIMEOUT_MS = 12_000
const MAX_RETRIES = 1
const DEADLINE_MS = 20_000

// The reply is short. This also limits what one call can cost.
const MAX_TOKENS = 4096

// If Anthropic's safety checks decline a request, it is tried once more on
// the model Anthropic recommends for that case, in the same call.
const FALLBACK = 'server-side-fallback-2026-07-01'

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming
type Message = Anthropic.Beta.Messages.BetaMessage

// The part of Anthropic's client used here, so tests can stand in for it.
export interface MessagesClient {
  beta: { messages: { create: (params: Params, options: { signal: AbortSignal }) => Promise<Message> } }
}

// What one call used. No text is recorded.
export interface Call {
  // The model that gave the reply, which differs from the one asked for if
  // the request was declined and tried on another.
  model: string
  stopReason: string | null
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  // From sending the request to having the reply, including a second
  // attempt if there was one. This is how long the visitor waited.
  ms: number
}

// Writes what a call used to the logs, for working out cost. The
// instructions are kept by the API for reuse. Tokens written to that store
// and tokens read back from it are charged at different rates from ordinary
// input, so each is logged.
function logCall(call: Call): void {
  log.info(
    `AI step: model=${call.model} stop=${call.stopReason} input=${call.inputTokens} cache_write=${call.cacheWriteTokens} cache_read=${call.cacheReadTokens} output=${call.outputTokens} ms=${call.ms}`,
  )
}

// Anthropic's client with the time limits above.
//
// The library can write every request to the logs, including what the
// visitor wrote, if ANTHROPIC_LOG is set to debug. The level is set here so
// that the environment cannot turn that on.
export function anthropicClient(apiKey: string): MessagesClient {
  return new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES, logLevel: 'warn' })
}

interface Options {
  apiKey: string
  // Leave out for DEFAULT_MODEL.
  model?: string
  // Adds the API's own message to the error when it rejects the form of a
  // request (a 400). The API does not promise that such a message never
  // quotes what was sent, so the app never sets this. It is for the test
  // set script, which only sends made-up text.
  describeBadRequests?: boolean
  client?: MessagesClient
  // Called with what each call used. Leave out to write it to the logs.
  record?: (call: Call) => void
}

// Problems with the key or the model name. They do not depend on what was
// sent, so the API's message is safe and useful to log.
const SETUP_PROBLEMS = [401, 403, 404]

export class AnthropicInterpreter implements Interpreter {
  readonly madeUp = false

  private readonly model: string

  private readonly describeBadRequests: boolean

  private readonly client: MessagesClient

  private readonly record: (call: Call) => void

  constructor({ apiKey, model, describeBadRequests = false, client, record = logCall }: Options) {
    this.model = model ?? DEFAULT_MODEL
    this.describeBadRequests = describeBadRequests
    this.client = client ?? anthropicClient(apiKey)
    this.record = record
  }

  // Describes a failure without anything the visitor wrote, in a message
  // written to be logged.
  private failure(err: unknown): LoggableError {
    // The overall time limit stops the call in the same way as a user would.
    if (err instanceof Anthropic.APIConnectionTimeoutError || err instanceof Anthropic.APIUserAbortError)
      return new LoggableError("Anthropic's API took too long")
    if (err instanceof Anthropic.APIConnectionError) return new LoggableError("Anthropic's API could not be reached")
    if (err instanceof Anthropic.APIError) {
      const status = err.status ?? 0
      const detail =
        SETUP_PROBLEMS.includes(status) || (status === 400 && this.describeBadRequests) ? `: ${err.message}` : ''
      return new LoggableError(
        `Anthropic's API returned ${err.status} ${err.type ?? 'error'} (request ${err.requestID ?? 'unknown'})${detail}`,
      )
    }
    return new LoggableError("The reply from Anthropic's API could not be read")
  }

  async interpret(conversation: Conversation): Promise<Interpretation> {
    const started = Date.now()
    let message: Message

    try {
      message = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: MAX_TOKENS,
          betas: [FALLBACK],
          fallbacks: 'default',
          // The task is narrow, so the least thinking is asked for.
          output_config: { effort: 'low', format: { type: 'json_schema', schema: REPLY_FORMAT } },
          system: [{ type: 'text', text: INSTRUCTIONS, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: conversationText(conversation) }],
        },
        { signal: AbortSignal.timeout(DEADLINE_MS) },
      )
    } catch (err) {
      throw this.failure(err)
    }

    const { usage } = message
    this.record({
      model: message.model,
      stopReason: message.stop_reason,
      inputTokens: usage.input_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      outputTokens: usage.output_tokens,
      ms: Date.now() - started,
    })

    if (message.stop_reason === 'refusal') {
      throw new LoggableError(
        `Anthropic's safety checks declined the request (${message.stop_details?.category ?? 'no category'})`,
      )
    }
    if (message.stop_reason !== 'end_turn')
      throw new LoggableError(`The reply from Anthropic's API stopped early (${message.stop_reason})`)

    const text = message.content.findLast(block => block.type === 'text')?.text
    let reply: Record<string, unknown>

    try {
      reply = JSON.parse(text ?? '') as Record<string, unknown>
    } catch (err) {
      throw this.failure(err)
    }

    // The app's own checks decide what is used (see interpreter.ts), so the
    // reply is passed on as it is.
    const { understood, nextQuestion, distress, ...reading } = reply ?? {}
    return { understood, reading, nextQuestion, distress } as unknown as Interpretation
  }
}
