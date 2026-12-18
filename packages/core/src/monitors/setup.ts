import type { Context } from '@earendil-works/chord/context'
import type { JsonRepresentation, JsonValue } from '@earendil-works/chord/json'
import type {
  AssistantMessage,
  Models,
  ThinkingLevel,
  ToolResultMessage,
  Usage,
} from '@earendil-works/pi-ai'
import * as schema from '@earendil-works/pi-schema'
import {
  AssistantEntry,
  configure,
  defineDocFamily,
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  ResetEntry,
  ToolResultEntry,
  ToolTask,
  type ConversationId,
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
import { normalized } from '../memory/store.ts'
import { entriesOf } from '../pi/entries.ts'
import { STAY_QUIET } from '../rooms/tools.ts'
import { membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { weekdayMinute } from '../time.ts'
import { callInput, defineTool } from '../tools.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import { DecisionEntry, NO_USAGE, recordCall } from '../workspace/decisions.ts'
import {
  Familiars,
  familiarDoc,
  familiarFor,
  familiarRecord,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import type { DryRun } from './index.ts'
import { Monitors, type Monitor, type NewMonitor } from './monitors.ts'
import { watchFor, watchParameters, type WatchArgs } from './tools.ts'

/**
 * Automatic monitors, apart from the chat and from memory. When a Familiar's
 * conversation goes quiet and it has something to watch (a webhook that has
 * had a message, or a connection offering resources), one small call reads
 * what people said since the last check, leaving out every message the chat
 * acted on, and may name one that shows someone cares about the state of
 * something the Familiar can watch. A set-up step then looks for a value
 * that tells it, in a conversation of its own with only two tools (`read`,
 * for looking things up with read-only connection tools, and `watch`), and
 * writes the monitor. One line saying so is all either puts in a room.
 *
 * State, each with one writer (the whole model is in
 * .plans/monitors-stage5-reset.md):
 * - `Acted` (per Familiar): for each recent chat input, whether its turn
 *   ran a tool that acts, and the read-only connection tools it ran. Written
 *   only by the `afterTool` hook, which also drops what a check has covered.
 * - `Suggestions` (per Familiar): `checked`, `looked` and `setup`. Written
 *   only by that Familiar's suggestion task.
 * - The suggestion task, at most one live per Familiar, started after a
 *   chat answer if none is live: it waits until the conversation is quiet,
 *   asks, and runs the set-up step itself, so steps never overlap.
 * - The Familiar's `watching` conversation: configured and reset by the
 *   suggestion task alone, one step at a time.
 */

/** The suggestion task's name, by which evals and hosts find it. */
export const SUGGEST_TASK = 'familiar.monitors.suggest'

/** The set-up step's extension: only the `watching` conversation selects it. */
export const SETUP_EXTENSION = 'familiar.monitors.setup'

/** How long a conversation is quiet before what was said in it is checked. */
export const QUIET_MS = 10 * 60_000

/** How much of what a Familiar watches, stopped and looked for a call sees, in characters. */
const LISTED = 400

/** How much of the newest people's messages a suggestion call reads, in characters. */
const MESSAGES = 4_000

/** How much of one message it reads. */
const MESSAGE = 600

/** How much of a tool's text, or a webhook's latest value, a set-up step reads. */
const READ = 6_000

/** The most tool rounds a set-up step takes. */
const SETUP_TURNS = 5

/** How many of a Familiar's chat inputs `Acted` keeps at most. */
const ACTED_KEPT = 100

/** How many "nothing to read" abouts a Familiar keeps. */
const LOOKED_KEPT = 20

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
    looked?: { about: string; at: number }[]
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

/**
 * Starts `familiar`'s checks from now, in `tx`: for a Familiar that had
 * chatted before automatic monitors, whose older inputs `Acted` never saw.
 */
export async function checkFromNow(tx: Tx, familiar: FamiliarId) {
  const page = await tx.scanEntries(
    { conversationId: familiar, order: 'descending' },
    1,
  )
  const newest = page.items[0]?.id
  if (newest !== undefined) {
    ;(await familiarDoc(tx, Suggestions, familiar)).checked = newest
  }
}

/** A person's message, as a suggestion call reads it. */
type Said = {
  /** Its number in the call. */
  n: number
  author: Author
  room: RoomId
  /** How the call shows it: who, where, when, the words, and what was read. */
  line: string
  text: string
  reads: string[]
  at: number
}

type SuggestStep =
  | { phase: 'wait' }
  /** Built in `wait`, so a rerun asks the same thing. */
  | {
      phase: 'suggest'
      through: EntryId
      messages: Said[]
      watching: string
      name: string
      memory: ModelChoice
    }
  /** The step's conversation is reset for it; a rerun submits the same input. */
  | { phase: 'setup'; reset: EntryId; about: string; input: string }

const finished = {
  status: 'terminal',
  outcome: { status: 'completed', result: null },
} as const

const aborted = {
  status: 'terminal',
  outcome: { status: 'aborted' },
} as const

const wait = { status: 'running', checkpoint: { phase: 'wait' } } as const

/** The suggestion call's instructions. */
export const suggestionInstructions = (name: string) =>
  `You look out for the people ${name}, an assistant, works with. You're given what ${name} can read, already watches, was stopped from watching and looked for before, then numbered messages people sent ${name} (under one, what ${name} looked at to answer it).

A message is worth watching only when it tells of a problem with something in their home or devices that keeps happening or is under way, which ${name} could notice by itself next time: a tank that keeps filling overnight, washing left in the machine again, a door that keeps being left open, a long print left running. A question about how something is now counts when it, or a message near it, tells of such a problem.

None is worth watching when it:
- asks how something is now and tells of no problem: answering was enough
- asks for a reminder, or for something to be done
- tells of something over and fixed
- is about something already watched, stopped or looked for, in any words
- is chat, thanks, or a worry about nothing in their home or devices

Answer with one line: "none", or the number of the one message worth watching and what to keep an eye on in a few words, as "2: the dehumidifier tank". Most of the time, "none".`

/** The set-up step's instructions: fixed, so every step's start is the same. */
export const SETUP_INSTRUCTIONS = `You set up a monitor for an assistant: a condition on a value that's sent to it, after which it tells a person when the condition holds. Nobody sees what you write here.

You're given what a person said, what to keep an eye on, and what the assistant can watch: webhook sources, with their latest values, and resources. Find the one value in them that tells this and call \`watch\` for it, choosing proactivity as they'd want it (quiet is fine at night). A tool can't be watched, only looked at first with \`read\`, such as for which states a device reports (with \`find\` and a few words to see only what mentions them; if nothing does, try other words or read it whole). If nothing you can watch tells this, or it's already watched, call nothing and answer only "Nothing to watch."`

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
  `${message.who}, in ${message.place}, ${weekdayMinute(message.at, timeZone)}: ${clip(message.text, MESSAGE)}${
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

/** The suggestion call's request: numbered message lines, then what the Familiar can watch. */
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

/** Whether `title` names the same thing as `about`, give or take wording. */
const sameThing = (title: string, about: string) => {
  const a = normalized(title)
  const b = normalized(about)
  return !!a && !!b && (a.includes(b) || b.includes(a))
}

/** Clips a list of titles to what's left of `budget`. */
const titles = (all: readonly string[], budget: { left: number }) => {
  const kept: string[] = []
  for (const title of all) {
    if (title.length + 2 > budget.left) {
      break
    }
    budget.left -= title.length + 2
    kept.push(title)
  }
  return kept.join('; ')
}

const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)}…` : text

/** A copy: what a commit reads is only readable inside it. */
const copy = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T

/** How many lines around each that mentions a word `linesAbout` keeps. */
const AROUND = 2

/**
 * The lines of `text` that mention any word of `find` (case aside), each
 * with `AROUND` lines either side; empty when none does.
 */
export const linesAbout = (text: string, find: string) => {
  const words = find
    .toLowerCase()
    .split(/\W+/)
    .filter((word) => word.length > 2)
  const lines = text.split('\n')
  const kept = new Set<number>()
  lines.forEach((line, index) => {
    const lower = line.toLowerCase()
    if (words.some((word) => lower.includes(word))) {
      for (let near = index - AROUND; near <= index + AROUND; near++) {
        kept.add(near)
      }
    }
  })
  let last = -1
  const out: string[] = []
  for (const index of [...kept]
    .filter((i) => i >= 0 && i < lines.length)
    .sort((a, b) => a - b)) {
    if (last >= 0 && index > last + 1) {
      out.push('…')
    }
    out.push(lines[index]!)
    last = index
  }
  return out.join('\n')
}

/** A read-only tool call as a call sees it: its name and the arguments that are IDs. */
const readLine = (tool: string, args: JsonObject) =>
  [
    tool.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, ''),
    ...Object.values(args).flatMap((value) =>
      typeof value === 'string' && ID_LIKE.test(value) ? [value] : [],
    ),
  ].join(' ')

export type SetupOptions = {
  models: Pick<Models, 'getModel' | 'completeSimple'>
  tools: Pick<ToolRunsApi, 'list' | 'read'>
  /** What a Familiar's memory, and so these calls, run on. */
  memoryOf: (tx: Tx, record: FamiliarRecord) => Promise<ModelChoice>
  /** Admits one proactive call under the month's cap. */
  admit: () => Promise<boolean>
  /** The webhook sources a Familiar may read, with their latest values. */
  sources: (
    familiar: FamiliarId,
  ) => Promise<{ id: string; name: string; value?: JsonValue }[]>
  /** The resources its connections let it subscribe to. */
  resources: (
    familiar: FamiliarId,
  ) => Promise<{ connection: string; uri: string; name?: string }[]>
  /** Creates an automatic monitor (see `addMonitor`), saying in its room what it's about. */
  create: (
    familiar: FamiliarId,
    monitor: NewMonitor,
    step: { id: string; about: string },
  ) => Promise<{ monitor: Monitor; dryRun: DryRun }>
  timeZone: string
  now: () => number
  context: Context
}

export function createSetup(harness: Harness, options: SetupOptions) {
  /**
   * What can tell `familiar` of a change now: webhook sources that have had
   * a message, and resources. Asks its connections, so never in a commit.
   */
  const watchable = async (familiar: FamiliarId) => {
    const [sources, resources] = await Promise.all([
      options.sources(familiar),
      options.resources(familiar).catch(() => []),
    ])
    return {
      sources: sources.filter(({ value }) => value !== undefined),
      resources,
    }
  }

  /**
   * What `familiar` can watch, watches, stopped and looked for, in about
   * `LISTED` characters of titles; undefined when it can watch nothing.
   */
  const summary = async (
    tx: Tx,
    familiar: FamiliarId,
    { sources, resources }: Awaited<ReturnType<typeof watchable>>,
  ) => {
    const readable = sources.map(({ name }) => name)
    const connections = [
      ...new Set(resources.map(({ connection }) => connection)),
    ]
    if (!connections.length && !readable.length) {
      return undefined
    }
    const own = await familiarDoc(tx, Monitors, familiar)
    const { looked = [] } = await familiarDoc(tx, Suggestions, familiar)
    const budget = { left: LISTED }
    const watched = titles(
      Object.values(own.monitors)
        .sort((a, b) => b.created - a.created)
        .map(({ notice }) => notice.title),
      budget,
    )
    const stopped = titles(
      [...own.removed].reverse().map(({ title }) => title),
      budget,
    )
    const nothing = titles(
      [...looked].reverse().map(({ about }) => about),
      budget,
    )
    return watchingText({ connections, readable, watched, stopped, nothing })
  }

  /**
   * Whether a candidate goes to a set-up step, as of `tx`: its room still
   * has the Familiar, and nothing it watches, stopped or looked for plainly
   * has its title. Saves a step; the write is checked by signal.
   */
  const admissible = async (
    tx: Tx,
    familiar: FamiliarId,
    { room, about }: Pick<SetupFor, 'room' | 'about'>,
  ) => {
    const record = (await tx.doc(Rooms)).rooms[room]
    if (!record || !membersOf(record).includes(familiar)) {
      return false
    }
    const own = await familiarDoc(tx, Monitors, familiar)
    const { looked = [] } = await familiarDoc(tx, Suggestions, familiar)
    return ![
      ...Object.values(own.monitors).map(({ notice }) => notice.title),
      ...own.removed.map(({ title }) => title),
      ...looked.map(({ about }) => about),
    ].some((title) => sameThing(title, about))
  }

  /**
   * The set-up step's input: the candidate, the time, and what the
   * Familiar can watch and look at. Everything that varies is here, after the fixed
   * instructions and tools, so each step's start is the same.
   */
  const stepInput = async (
    familiar: FamiliarId,
    watching: string,
    said: Said,
    about: string,
  ) => {
    const [{ sources, resources }, tools] = await Promise.all([
      watchable(familiar),
      options.tools.list(familiar),
    ])
    const readers = tools.filter(
      ({ annotations, askBeforeRunning }) =>
        annotations?.readOnlyHint === true && !askBeforeRunning,
    )
    return [
      `${said.author.name} said, ${weekdayMinute(said.at, options.timeZone)}: "${said.text}"`,
      ...(said.reads.length
        ? [`The assistant looked at: ${said.reads.join('; ')}.`]
        : []),
      `Keep an eye on: ${about}.`,
      `It is now ${weekdayMinute(options.now(), options.timeZone)}.`,
      '',
      watching,
      `Read-only tools (call with read): ${
        readers
          .map(
            ({ name, description, parameters }) =>
              `${name}: ${clip(description ?? '', 200)} ${clip(JSON.stringify(parameters ?? {}), 300)}`,
          )
          .join('\n') || 'none'
      }`,
      `Webhook sources: ${
        sources
          .map(
            ({ id, name, value }) =>
              `${name} (${id}): ${clip(JSON.stringify(value), READ)}`,
          )
          .join('; ') || 'none'
      }.`,
      `Resources: ${
        resources
          .map(
            ({ connection, uri, name }) =>
              `${uri} on ${connection}${name ? ` (${name})` : ''}`,
          )
          .join('; ') || 'none'
      }.`,
    ].join('\n')
  }

  /** The step's `read`: a read-only connection tool, through `tools.read`, which checks it again. */
  const readTool = defineTool({
    name: 'read',
    description:
      'Runs one of the read-only tools listed and returns its text, or with `find` only the lines that mention any of its words, and the lines around them.',
    parameters: schema.obj({
      tool: schema.str(),
      args: schema.unsafe<JsonObject>({ type: 'object' }),
      find: schema.opt(
        schema.str({ description: 'A few words, such as "freezer door"' }),
      ),
    }),
    replay: 'safe',
    execute: async ({ tool, args, find }, api, context) => {
      const familiar = await api.commit(
        (tx) => familiarFor(tx, api.conversationId),
        context,
      )
      const result = await options.tools.read({ familiar, tool, args })
      if (result.outcome !== 'read') {
        throw new Error(
          result.outcome === 'failed'
            ? (result.message ?? 'It failed.')
            : `${tool} isn't one of the read-only tools listed.`,
        )
      }
      const found = find ? linesAbout(result.text, find) : result.text
      const text = !found
        ? `Nothing mentions ${find}: try other words.`
        : found.length > READ
          ? `${found.slice(0, READ)}\n[Cut at ${READ} of ${found.length} characters: ask for less, with \`find\` or by ID.]`
          : found
      return { output: [{ type: 'text', text }] }
    },
  })

  /** The step's `watch`: an automatic monitor for the step's candidate; it ends the step. */
  const watchTool = defineTool({
    name: 'watch',
    description:
      'Watch one value: when the condition holds, the person is told. Signals: { source, path } (a webhook source) or { connection, resource, path }. A path is a dot path into the value, never a list position.',
    parameters: watchParameters,
    // The monitor's ID is the step's, and its room is told in the commit
    // that makes it: a rerun finds it made and changes nothing.
    replay: 'safe',
    execute: async (args, api, context) => {
      const target = await api.commit(async (tx) => {
        const familiar = await familiarFor(tx, api.conversationId)
        const { setup } = await familiarDoc(tx, Suggestions, familiar)
        const made =
          !!setup &&
          Object.hasOwn(
            (await familiarDoc(tx, Monitors, familiar)).monitors,
            setup.monitor,
          )
        return setup && { familiar, setup: copy(setup), made }
      }, context)
      if (!target) {
        throw new Error('There is nothing to set up now.')
      }
      const { familiar, setup, made } = target
      if (made) {
        return {
          output: [{ type: 'text', text: 'Watching it already.' }],
          control: { terminate: true },
        }
      }
      const text = await watchFor(
        (monitor) =>
          options.create(familiar, monitor, {
            id: setup.monitor,
            about: setup.about,
          }),
        args as WatchArgs,
        setup.room,
        setup.creator,
      )
      return { output: [{ type: 'text', text }], control: { terminate: true } }
    },
  })

  /**
   * After each tool a Familiar's chat runs, model-issued or nested, notes
   * on the input its turn answers whether it acted, or what it read. The
   * one writer of `Acted`, it also drops inputs a check has covered.
   */
  const noteTool = hook(ToolTask, {
    afterTool: async (call, result, api, context) => {
      const familiar = api.conversationId as FamiliarId
      // Only a Familiar's chat: its conversation ID is the Familiar's.
      const registry = await harness.snapshot(Familiars, context)
      if (!registry?.familiars[familiar]) {
        return undefined
      }
      const looks = LOOKING.has(call.name)
      const tools = looks
        ? []
        : await options.tools.list(familiar).catch(() => [])
      const connection = tools.find(({ name }) => name === call.name)
      const reads =
        connection?.annotations?.readOnlyHint === true
          ? readLine(call.name, call.arguments as JsonObject)
          : undefined
      // A failed look shows nothing; a failed act still counts, as the
      // device may have acted before the call failed.
      if ((looks && !reads) || (result.isError && (looks || reads))) {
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

  /** The suggestion call: the number of a message to watch, and what about; undefined for none. */
  const suggest = async (
    familiar: FamiliarId,
    step: Extract<SuggestStep, { phase: 'suggest' }>,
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

  /**
   * What the step that began at `reset` did: watched (its `watch` ran
   * without an error), nothing (it answered without watching, and no tool
   * failed), or failed. Only nothing is remembered as looked for: a read
   * that failed, such as an offline connection, says nothing of it.
   */
  const outcomeOf = async (
    tx: Tx,
    watching: ConversationId,
    reset: EntryId,
  ) => {
    let watched = false
    let answered = false
    let errored = false
    for await (const entry of entriesOf(tx, {
      conversationId: watching,
      order: 'ascending',
      minEntryId: reset,
    })) {
      if (ToolResultEntry.is(entry)) {
        const result = entry.model?.[0] as ToolResultMessage | undefined
        watched ||= result?.toolName === 'watch' && !result.isError
        errored ||= result?.isError === true
      } else if (AssistantEntry.is(entry)) {
        const message = entry.model?.[0] as AssistantMessage | undefined
        answered ||= message?.stopReason === 'stop'
      }
    }
    return watched ? 'watched' : answered && !errored ? 'nothing' : 'failed'
  }

  const SuggestTask = defineTask<{ familiar: FamiliarId }, SuggestStep, null>({
    name: SUGGEST_TASK,
    version: 2,
    initial: () => ({ phase: 'wait' }),
    phases: {
      // Decided in one commit: finish, sleep until quiet, or check.
      wait: async (task, runtime, context) => {
        const { familiar } = task.input
        const found = await watchable(familiar)
        await runtime.commit(async (tx) => {
          if (!(await tx.doc(Familiars)).familiars[familiar]) {
            return finished
          }
          const state = await familiarDoc(tx, Suggestions, familiar)
          const acted = (await familiarDoc(tx, Acted, familiar)).inputs
          // Full, `Acted` has dropped older inputs: what they did is unknown,
          // so they're never read.
          const kept = Object.keys(acted).map(Number)
          const floor = kept.length >= ACTED_KEPT ? Math.min(...kept) : 0
          const rooms = await tx.doc(Rooms)
          const said: Omit<Said, 'n' | 'line'>[] = []
          // The newest entry every turn before has finished by.
          let through: EntryId | undefined
          let open = false
          for await (const entry of entriesOf(tx, {
            conversationId: familiar,
            order: 'ascending',
            ...(state.checked !== undefined && {
              minEntryId: (state.checked + 1) as EntryId,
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
          // Only messages whose turns have finished: an open one waits.
          const ready = open ? said.slice(0, -1) : said
          const watching = ready.length
            ? await summary(tx, familiar, found)
            : undefined
          if (!watching) {
            if (through !== undefined && !open) {
              state.checked = through
            }
            return finished
          }
          const quiet = ready.at(-1)!.at + QUIET_MS
          if (open || runtime.now() < quiet) {
            return open
              ? finished
              : {
                  status: 'sleeping',
                  until: quiet,
                  checkpoint: { phase: 'wait' },
                }
          }
          // The newest messages, up to `MESSAGES` characters, numbered.
          const messages: Said[] = []
          let left = MESSAGES
          for (const message of ready.toReversed()) {
            const line = messageLine(
              {
                ...message,
                who: message.author.name,
                place: placeOf(rooms, message.room),
              },
              options.timeZone,
            )
            left -= line.length
            if (left < 0) {
              break
            }
            messages.unshift({ ...message, n: 0, line })
          }
          messages.forEach((message, index) => {
            message.n = index + 1
            message.line = `${index + 1}. ${message.line}`
          })
          const record = await familiarRecord(tx, familiar)
          return {
            status: 'running',
            checkpoint: copy({
              phase: 'suggest' as const,
              through: through!,
              messages,
              watching,
              name: record.name,
              memory: await options.memoryOf(tx, record),
            }),
          }
        }, context)
      },

      suggest: async (task, runtime, context) => {
        const step = task.state.checkpoint
        if (step.phase !== 'suggest') {
          return
        }
        const { familiar } = task.input
        const candidate = await suggest(familiar, step)
        let worth = false
        if (candidate) {
          await runtime.commit(async (tx) => {
            worth = await admissible(tx, familiar, {
              room: candidate.said.room,
              about: candidate.about,
            })
            return undefined
          }, context)
        }
        // Admitted once, before the commit that starts the step, so a
        // rerun of `setup` never counts again.
        const admitted = candidate && worth && (await options.admit())
        const input =
          candidate && admitted
            ? await stepInput(
                familiar,
                step.watching,
                candidate.said,
                candidate.about,
              )
            : ''
        await runtime.commit(async (tx) => {
          const state = await familiarDoc(tx, Suggestions, familiar)
          // What was checked and its one step, in one commit.
          state.checked = step.through
          if (!candidate || !admitted) {
            return wait
          }
          const record = await familiarRecord(tx, familiar)
          const { model, thinkingLevel } = await options.memoryOf(tx, record)
          await configure(tx, record.watching, {
            model,
            thinkingLevel,
            extensions: [setupExtension],
            instructions: SETUP_INSTRUCTIONS,
            maxTurns: SETUP_TURNS,
          })
          const reset = await tx.appendEntry(ResetEntry, record.watching, {
            head: 'self',
          })
          state.setup = {
            room: candidate.said.room,
            creator: candidate.said.author,
            about: candidate.about,
            monitor: `step ${record.watching} ${reset.id}`,
          }
          return {
            status: 'running',
            checkpoint: {
              phase: 'setup',
              reset: reset.id,
              about: candidate.about,
              input,
            },
          }
        }, context)
      },

      setup: async (task, runtime, context) => {
        const step = task.state.checkpoint
        if (step.phase !== 'setup') {
          return
        }
        const { familiar } = task.input
        let watching: ConversationId | undefined
        await runtime.commit(async (tx) => {
          watching = (await tx.doc(Familiars)).familiars[familiar]?.watching
          return watching === undefined ? finished : undefined
        }, context)
        if (watching === undefined) {
          return
        }
        const handle = await runtime.conversation(watching, context)
        if (handle) {
          const submission = await handle.submit(
            {
              type: 'input',
              content: step.input,
              requestId: `setup:${step.reset}`,
            },
            context,
          )
          await submission.wait(context)
        }
        await runtime.commit(async (tx) => {
          const state = await familiarDoc(tx, Suggestions, familiar)
          delete state.setup
          // Only a real miss is remembered: a failure says nothing of it.
          if ((await outcomeOf(tx, watching!, step.reset)) === 'nothing') {
            state.looked = [
              ...(state.looked ?? []),
              { about: step.about, at: runtime.now() },
            ].slice(-LOOKED_KEPT)
          }
          return wait
        }, context)
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => aborted, context),
  })

  /**
   * Starts `familiar`'s suggestion task in `tx` unless one is live. A scan
   * of the task table, so call it before the commit writes any.
   */
  const ensureSuggestion = async (tx: Tx, familiar: FamiliarId) => {
    for (const status of [
      'pending',
      'running',
      'waiting',
      'sleeping',
    ] as const) {
      const page = await tx.scanTasks(
        { conversationId: familiar, kind: SUGGEST_TASK, status },
        1,
      )
      if (page.items.length) {
        return
      }
    }
    // Background, so it never keeps the conversation busy while it sleeps.
    await tx.createTask(
      SuggestTask,
      { familiar },
      {
        ownership: { kind: 'conversation' },
        conversationId: familiar,
        background: true,
      },
    )
  }

  /** After each answer in a Familiar's chat, its suggestion task runs. */
  const afterAnswer = hook(GenerationTask, {
    afterResponse: async (message, api, context) => {
      if (message.stopReason !== 'stop') {
        return
      }
      await harness.commit(async (tx) => {
        const familiar = api.conversationId as FamiliarId
        if ((await tx.doc(Familiars)).familiars[familiar]) {
          await ensureSuggestion(tx, familiar)
        }
      }, context)
    },
  })

  const setupExtension = defineExtension({
    name: SETUP_EXTENSION,
    tools: [readTool, watchTool],
  })

  return {
    tasks: [SuggestTask],
    /** For the chat: what its turns ran, and the suggestion task after answers. */
    hooks: [afterAnswer, noteTool],
    /** For the `watching` conversation only. */
    extension: setupExtension,
  }
}
