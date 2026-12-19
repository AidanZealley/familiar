import type { Context } from '@earendil-works/chord/context'
import type { JsonRepresentation } from '@earendil-works/chord/json'
import type {
  AssistantMessage,
  Models,
  ThinkingLevel,
  ToolResultMessage,
  Usage,
} from '@earendil-works/pi-ai'
import {
  AssistantEntry,
  defineDocFamily,
  hook,
  ToolResultEntry,
  ToolTask,
  type EntryId,
  type Harness,
  type JsonObject,
  type Tx,
} from '@earendil-works/pi-durable'
import { TOOL_SEARCH_TOOL_NAME } from '@earendil-works/pi-durable/tool-search'
import {
  MESSAGE_KIND,
  saidBy,
  type Author,
  type InRoom,
} from '../conversation/message.ts'
import type { ModelChoice } from '../conversation/models.ts'
import { placeOf } from '../memory/exchanges.ts'
import { entriesOf } from '../pi/entries.ts'
import { STAY_QUIET } from '../rooms/tools.ts'
import { Rooms, type RoomId } from '../rooms/rooms.ts'
import { weekdayMinute } from '../time.ts'
import { callInput } from '../tools.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import { DecisionEntry, NO_USAGE, recordCall } from '../workspace/decisions.ts'
import {
  Familiars,
  familiarDoc,
  type FamiliarId,
} from '../workspace/familiars.ts'

/** How long a conversation is quiet before what was said in it is checked. */
export const QUIET_MS = 10 * 60_000

/** How much of the newest people's messages a suggestion call reads, in characters. */
const MESSAGES = 4_000

/** How much of one message it reads. */
const MESSAGE = 600

/** How many of a Familiar's chat inputs `Acted` keeps at most. */
const ACTED_KEPT = 100

/** How long a suggestion call may take. */
const SUGGEST_TIMEOUT_MS = 30_000

/**
 * Tools a chat runs that only look: what a message's turn may run and
 * still be a candidate. A connection's tool looks when it says so
 * (`readOnlyHint`); every other tool acts, unknown ones included.
 */
const LOOKING = new Set([
  'recall',
  'read_memory',
  'current_time',
  'list_schedules',
  'monitors__list',
  'monitors__context',
  'codemode',
  TOOL_SEARCH_TOOL_NAME,
  STAY_QUIET,
])

/** An argument value worth showing a call: an ID, never words. */
const ID_LIKE = /^[\w.:/-]{1,80}$/

/** What a chat input's turn ran. */
type Turn = {
  /** It ran a tool that acts, such as turning a light off, or `watch`. */
  acted?: true
  /** The read-only connection tools it ran, each with its ID-like arguments. */
  reads?: string[]
}

/** Each Familiar's recent chat inputs by entry ID, and what their turns ran. Written only by the `afterTool` hook. */
export const Acted = defineDocFamily<{ inputs: Record<string, Turn> }, null>({
  kind: 'familiar.monitors.acted',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({ inputs: {} }),
  checkpointWhen: () => true,
})

/** The candidate a set-up step is for. */
type SetupFor = {
  room: RoomId
  creator: Author
  about: string
  /**
   * The ID its monitor gets, from the step's reset: a second `watch` in
   * the step, or a rerun of one, is refused rather than making another.
   */
  monitor: string
}

/** Where suggestion checks got to. Written only by the Familiar's suggestion task. */
export const Suggestions = defineDocFamily<
  {
    /** The newest chat entry a check has covered. */
    checked?: EntryId
    /** Recent candidates a step looked for and found nothing to read. */
    looked?: { about: string }[]
    /** The candidate the running step is for, read by its `watch`. */
    setup?: SetupFor
  },
  null
>({
  kind: 'familiar.monitors.suggestions',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
})

/** A person's message, as a suggestion call reads it. */
export type Said = {
  author: Author
  room: RoomId
  text: string
  reads: string[]
  at: number
}

/** The suggestion call's instructions. */
const suggestionInstructions = (name: string) =>
  `You look out for the people ${name}, an assistant, works with. You're given what ${name} can read, already watches, was stopped from watching and looked for before, then numbered messages people sent ${name} (under one, what ${name} looked at to answer it).

A message is worth watching only when it tells of a problem with something in their home or devices that keeps happening or is under way, which ${name} could notice by itself next time: a tank that keeps filling overnight, washing left in the machine again, a door that keeps being left open, a long print left running. A question about how something is now counts when it, or a message near it, tells of such a problem.

None is worth watching when it:
- asks how something is now and tells of no problem: answering was enough
- asks for a reminder, or for something to be done
- tells of something over and fixed
- is about the same problem already watched, stopped or looked for, in any words
- is chat, thanks, or a worry about nothing in their home or devices

Answer with one line: "none", or the number of the one message worth watching and what to keep an eye on in a few words, as "2: the dehumidifier tank". Most of the time, "none".`

/** A person's message as a suggestion call shows it, unnumbered. */
export const messageLine = (
  message: {
    who: string
    place: string
    at: number
    text: string
    reads: string[]
  },
  timeZone: string,
) =>
  `${message.who}, in ${message.place}, ${weekdayMinute(message.at, timeZone)}: ${message.text}${
    message.reads.length ? `\n  (looked at: ${message.reads.join('; ')})` : ''
  }`

/** What a Familiar can watch, watches, was stopped from and looked for, as a call reads it. */
export const watchingText = ({
  connections,
  readable,
  watched,
  stopped,
  nothing,
}: {
  connections: readonly string[]
  readable: readonly string[]
  watched: string
  stopped: string
  nothing: string
}) =>
  [
    `Can read: ${[
      ...(connections.length ? [`connections ${connections.join(', ')}`] : []),
      ...(readable.length ? [`webhooks ${readable.join(', ')}`] : []),
    ].join('; ')}.`,
    `Watches: ${watched || '(nothing)'}.`,
    ...(stopped ? [`Stopped, never to suggest again: ${stopped}.`] : []),
    ...(nothing ? [`Looked for before, nothing to read: ${nothing}.`] : []),
  ].join('\n')

/** The suggestion call's request: what the Familiar can watch, then numbered messages. */
export const suggestionContext = (
  name: string,
  lines: readonly string[],
  watching: string,
  now: number,
) => ({
  systemPrompt: suggestionInstructions(name),
  messages: [
    {
      role: 'user' as const,
      content: [
        `What ${name} can watch:`,
        watching,
        '',
        'Messages, oldest first:',
        ...lines,
      ].join('\n'),
      timestamp: now,
    },
  ],
})

/** The suggestion call's answer: a message number in 1..`count` and what about, or undefined for none. */
export const candidateOf = (answer: AssistantMessage, count: number) => {
  const text = answer.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
  const [, number, about] = /^\W*(\d+)\s*[:.)-]\s*(.+)$/m.exec(text) ?? []
  const message = Number(number)
  const words = about?.replace(/["*]/g, '').trim()
  return Number.isInteger(message) && message >= 1 && message <= count && words
    ? { message, about: clip(words, 80) }
    : undefined
}

export const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)}…` : text

/** A read-only tool call as a call sees it: its name and the arguments that are IDs. */
const readLine = (tool: string, args: JsonObject) =>
  [
    tool.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, ''),
    ...Object.values(args).flatMap((value) =>
      typeof value === 'string' && ID_LIKE.test(value) ? [value] : [],
    ),
  ].join(' ')

/**
 * After each tool a Familiar's chat runs, model-issued or nested, notes
 * on the input its turn answers whether it acted, or what it read. The
 * one writer of `Acted`, it also drops inputs a check has covered.
 */
export const observeTools = (
  harness: Harness,
  tools: Pick<ToolRunsApi, 'list'>,
) =>
  hook(ToolTask, {
    afterTool: async (call, result, api, context) => {
      const familiar = api.conversationId as FamiliarId
      // Only a Familiar's chat: its conversation ID is the Familiar's.
      const registry = await harness.snapshot(Familiars, context)
      if (!registry?.familiars[familiar]) {
        return undefined
      }
      if (LOOKING.has(call.name)) {
        return undefined
      }
      const connection = (await tools.list(familiar).catch(() => [])).find(
        ({ name }) => name === call.name,
      )
      const reads =
        connection?.annotations?.readOnlyHint === true
          ? readLine(call.name, call.arguments as JsonObject)
          : undefined
      // A failed look shows nothing; a failed act still counts, as the
      // device may have acted before the call failed.
      if (result.isError && reads) {
        return undefined
      }
      await harness.commit(async (tx) => {
        if (!(await tx.doc(Familiars)).familiars[familiar]) {
          return
        }
        const input = await callInput(tx, api.taskId)
        if (input?.kind !== MESSAGE_KIND) {
          return
        }
        const { checked } = await familiarDoc(tx, Suggestions, familiar)
        const state = await familiarDoc(tx, Acted, familiar)
        const kept = Object.keys(state.inputs)
          .map(Number)
          .filter((id) => checked === undefined || id > checked)
          .sort((a, b) => a - b)
          .slice(-ACTED_KEPT + 1)
        const inputs: Record<string, Turn> = {}
        for (const id of kept) {
          inputs[id] = state.inputs[id]!
        }
        const turn = { ...inputs[input.id] }
        if (reads) {
          turn.reads = [...new Set([...(turn.reads ?? []), reads])].slice(-5)
        } else {
          turn.acted = true
        }
        inputs[input.id] = turn
        state.inputs = inputs
      }, context)
      return undefined
    },
  })

export async function recentMessages(
  tx: Tx,
  familiar: FamiliarId,
  checked?: EntryId,
) {
  const acted = (await familiarDoc(tx, Acted, familiar)).inputs
  // Full, `Acted` has dropped older inputs: what they did is unknown,
  // so they're never read.
  const kept = Object.keys(acted).map(Number)
  const floor = kept.length >= ACTED_KEPT ? Math.min(...kept) : 0

  const said: Said[] = []
  // The newest entry every turn before has finished by.
  let through: EntryId | undefined
  let open = false
  for await (const entry of entriesOf(tx, {
    conversationId: familiar,
    order: 'ascending',
    ...(checked !== undefined && {
      minEntryId: (checked + 1) as EntryId,
    }),
  })) {
    const message = entry.kind === MESSAGE_KIND && saidBy(entry)
    if (message) {
      open = true
      const room = (entry.data as InRoom | undefined)?.room
      const turn = acted[entry.id]
      // What the chat acted on is the chat's job, done.
      if (
        message.role === 'person' &&
        room !== undefined &&
        entry.id >= floor &&
        !turn?.acted
      ) {
        said.push({
          author: message.author,
          room,
          at: message.at,
          text: clip(message.text, MESSAGE),
          reads: turn?.reads ?? [],
        })
      }
    } else if (AssistantEntry.is(entry)) {
      const answer = entry.model?.[0] as AssistantMessage | undefined
      if (answer && answer.stopReason !== 'toolUse') {
        open = false
        through = entry.id
      }
    } else if (ToolResultEntry.is(entry)) {
      // Staying quiet ends a turn without an answer.
      const result = entry.model?.[0] as ToolResultMessage | undefined
      if (result?.toolName === STAY_QUIET) {
        open = false
        through = entry.id
      }
    }
  }

  if (open || through === undefined) {
    return undefined
  }
  return { said, through }
}

export async function numberedMessages(
  tx: Tx,
  ready: Said[],
  timeZone: string,
) {
  const rooms = await tx.doc(Rooms)
  // The newest messages, up to `MESSAGES` characters, numbered.
  const messages: (Said & { line: string })[] = []
  let left = MESSAGES
  for (const message of ready.toReversed()) {
    const line = messageLine(
      {
        ...message,
        who: message.author.name,
        place: placeOf(rooms, message.room),
      },
      timeZone,
    )
    left -= line.length
    if (left < 0) {
      break
    }
    messages.unshift({ ...message, line })
  }

  messages.forEach((message, index) => {
    message.line = `${index + 1}. ${message.line}`
  })
  return messages
}

/** The suggestion call: the number of a message to watch, and what about; undefined for none. */
export const suggest = async (
  harness: Harness,
  options: {
    models: Pick<Models, 'getModel' | 'completeSimple'>
    now: () => number
    context: Context
  },
  familiar: FamiliarId,
  step: SuggestionInput,
) => {
  const { model, thinkingLevel } = step.memory
  const found = options.models.getModel(model.provider, model.modelId)
  if (!found) {
    return undefined
  }
  let message: AssistantMessage
  try {
    message = await options.models.completeSimple(
      found,
      suggestionContext(
        step.name,
        step.messages.map(({ line }) => line),
        step.watching,
        options.now(),
      ),
      {
        signal: AbortSignal.timeout(SUGGEST_TIMEOUT_MS),
        maxTokens: 2_000,
        sessionId: `familiar-suggest-${familiar}`,
        ...(thinkingLevel !== 'off' && {
          reasoning: thinkingLevel as ThinkingLevel,
        }),
      },
    )
  } catch {
    return undefined
  }
  await recordCall(
    harness,
    familiar,
    {
      kind: DecisionEntry.kind,
      data: {
        provider: message.provider,
        model: message.model,
        at: message.timestamp,
        usage: (message.usage ?? NO_USAGE) as JsonRepresentation<Usage>,
      },
    },
    options.context,
  ).catch(() => {})
  const candidate = candidateOf(message, step.messages.length)
  return (
    candidate && {
      said: step.messages[candidate.message - 1]!,
      about: candidate.about,
    }
  )
}

export type SuggestionInput = {
  messages: (Said & { line: string })[]
  watching: string
  name: string
  memory: ModelChoice
}
