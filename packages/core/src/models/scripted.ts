import type {
  AssistantMessage,
  Message,
  TranscriptContext,
} from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type RegisterFauxProviderOptions,
} from '@earendil-works/pi-ai/providers/faux'
import {
  readJobReport,
  readMessage,
  textOf,
  type JobOutcome,
} from '../conversation/message.ts'
import { readJobInput } from '../jobs/prompts.ts'
import { withoutRecall } from '../memory/recall.ts'
import { introducedAs } from '../persona.ts'
import { readRelay } from '../rooms/log.ts'
import { SCHEDULED_PREFIX } from '../schedules/task.ts'

type Said = NonNullable<ReturnType<typeof readMessage>>

/** A person's message, after the people's earlier messages in this request. */
export type ScriptedMessage = { type: 'message'; earlier: Said[] } & Said

/**
 * What a scripted model is asked, read from the request Familiar sends:
 * which Familiar is answering, by name, unless it's memory's own call.
 */
export type ScriptedRequest = {
  context: TranscriptContext
  familiar?: string
} & (
  | ScriptedMessage
  /** A tool the script called has returned. */
  | { type: 'tool-result'; name: string; output: string; isError: boolean }
  /** A schedule's prompt has come due. */
  | { type: 'scheduled' }
  /** Another Familiar's reply in a room, by name. */
  | { type: 'reply'; from: string; text: string }
  /** What a background job is told: its brief, a change to it, or to report. */
  | { type: 'job'; title: string; text: string }
  /** A background job's report, given to the chat that started it. */
  | { type: 'job-report'; title: string; outcome: JobOutcome; text: string }
  /**
   * Memory's own call, which answers by calling `call`: filing what people
   * said (`file`) or tidying a page (`tidy`). `keepNothing` answers it.
   */
  | { type: 'memory'; call: 'file' | 'tidy' }
  /** Work nobody is waiting on, such as compaction. */
  | { type: 'background' }
)

/**
 * The input itself: a room's input carries what the Familiar was shown from
 * the room first, as an earlier part (see rooms/turn.ts), so it's the last.
 */
const inputText = (message: Message) => {
  const { content } = withoutRecall(message)
  return typeof content === 'string'
    ? content
    : (content.findLast((part) => part.type === 'text')?.text ?? '')
}

/** Memory's call a request is, from the one tool memory's conversation offers. */
function memoryCall({ messages }: TranscriptContext) {
  const offered = messages.flatMap((message) =>
    message.role === 'system'
      ? (message.toolsAdded ?? []).map((tool) => tool.name)
      : [],
  )
  return offered.includes('file')
    ? 'file'
    : offered.includes('tidy')
      ? 'tidy'
      : undefined
}

/** The Familiar a request is for, from its prompt's introduction. */
function familiarOf({ messages }: TranscriptContext) {
  for (const message of messages) {
    const introduction =
      message.role === 'system' ? message.sections?.introduction : undefined
    if (introduction) {
      return introducedAs(introduction)
    }
  }
  return undefined
}

/**
 * Memory's call answered keeping nothing: filing nothing, or a page left
 * without a profile.
 */
export const keepNothing = (call: 'file' | 'tidy') =>
  fauxAssistantMessage(
    [fauxToolCall(call, call === 'file' ? {} : { profile: '' })],
    { stopReason: 'toolUse' },
  )

/**
 * Reads the input a request answers: its newest person's message, schedule,
 * handoff or tool result. Anything after it, such as a recall note or a plugin's note, is
 * context for that input. Memory's own calls read as `memory`. Compaction
 * carries no person's message or schedule, so it reads as background unless
 * the script called a tool there.
 */
function readRequest(context: TranscriptContext): ScriptedRequest {
  const { messages } = context
  const call = memoryCall(context)
  if (call) {
    return { type: 'memory', call, context }
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'toolResult') {
      return {
        type: 'tool-result',
        name: message.toolName,
        output: textOf(message),
        isError: message.isError,
        context,
      }
    }
    if (message.role !== 'user') {
      continue
    }
    const text = inputText(message)
    if (text.startsWith(SCHEDULED_PREFIX)) {
      return { type: 'scheduled', context }
    }
    const reply = readRelay(text)
    if (reply) {
      return { type: 'reply', ...reply, context }
    }
    const job = readJobInput(text)
    if (job) {
      return { type: 'job', ...job, context }
    }
    const report = readJobReport(text)
    if (report) {
      return { type: 'job-report', ...report, context }
    }
    const said = readMessage(text)
    if (said) {
      const earlier = messages
        .slice(0, index)
        .flatMap((other) =>
          other.role === 'user' ? (readMessage(inputText(other)) ?? []) : [],
        )
      return { type: 'message', ...said, earlier, context }
    }
  }
  return { type: 'background', context }
}

/**
 * Models that answer every request with `respond`, for demos and tests.
 * Familiar's requests arrive already read, so a script depends on what was
 * asked rather than on Familiar's prompts. `options` go to the faux provider,
 * such as its models and how fast replies stream.
 */
export function scriptedModels(
  respond: (
    request: ScriptedRequest,
    /** Aborted when the request is, such as when its run is stopped. */
    signal?: AbortSignal,
  ) => AssistantMessage | Promise<AssistantMessage>,
  options?: RegisterFauxProviderOptions,
) {
  const faux = fauxProvider(options)
  // The provider answers from a queue, so each answer queues the next.
  const step = (
    context: TranscriptContext,
    options?: { signal?: AbortSignal },
  ) => {
    faux.appendResponses([step])
    const familiar = familiarOf(context)
    return respond(
      { ...readRequest(context), ...(familiar && { familiar }) },
      options?.signal,
    )
  }
  faux.setResponses([step])
  const models = createModels()
  models.setProvider(faux.provider)
  return models
}
