import type { JsonValue } from '@earendil-works/chord/json'
import * as schema from '@earendil-works/pi-schema'
import {
  defineDocFamily,
  defineTask,
  GenerationTask,
  hook,
  type EntryId,
  type Harness,
  type JsonObject,
  type Tx,
} from '@earendil-works/pi-durable'
import {
  MESSAGE_KIND,
  saidBy,
  type Author,
  type InRoom,
} from '../conversation/message.ts'
import type { ModelChoice } from '../conversation/models.ts'
import { placeOf } from '../memory/exchanges.ts'
import { normalized } from '../memory/store.ts'
import { defaultPersona } from '../persona.ts'
import { entriesOf } from '../pi/entries.ts'
import { membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { weekdayMinute } from '../time.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import {
  Familiars,
  familiarDoc,
  familiarRecord,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import type { DryRun } from './index.ts'
import { Monitors, type Monitor, type NewMonitor } from './monitors.ts'
import type { CallTool, ToolCall } from './proactive.ts'
import { granted, Sources } from './sources.ts'
import {
  WATCH_DESCRIPTION,
  watchFor,
  watchParameters,
  type WatchArgs,
} from './tools.ts'

/**
 * Automatic monitors, apart from the chat and from memory. When a
 * Familiar's conversation goes quiet, a small suggestion call reads what
 * people said since the last check and proposes at most one thing someone
 * clearly cares about the state of (a candidate). A set-up step, a call of
 * its own with only read-only tools and `watch`, then looks for a value
 * that tells it and writes the monitor, which announces itself: the only
 * thing either puts in a room. Code gates the step (a candidate resting on
 * a person's words, a title nothing watched or stopped already has, the
 * proactive cap) and `addMonitor` gates the write by signal.
 *
 * State, each with one writer:
 * - `Suggestions` (per Familiar): `checked`, the newest chat entry a check
 *   has covered. Written only by that Familiar's suggestion task.
 * - The suggestion task: at most one live per Familiar. It finds when the
 *   conversation went quiet from the transcript itself (its newest
 *   person's message after `checked`, plus `QUIET_MS`), so a new message
 *   moves its time without anyone telling it; it finishes once there's
 *   nothing left to check. After each answer in the chat, one is started
 *   if none is live. Commits run one at a time and a message's entry is
 *   committed before the answer to it, so either the live task's next
 *   commit sees the message, or it had finished and a new one starts.
 * - Set-up tasks: one per candidate, created in the commit that moves
 *   `checked` past the messages it came from, so a check makes at most one.
 */

/** The suggestion task's name, by which evals and hosts find it. */
export const SUGGEST_TASK = 'familiar.monitors.suggest'

/** The set-up step's task name. */
export const SETUP_TASK = 'familiar.monitors.setup'

/** How long a conversation is quiet before what was said in it is checked. */
export const QUIET_MS = 10 * 60_000

/** How much of what a Familiar watches and stopped a call sees, in characters. */
const LISTED = 300

/** How much of the newest people's messages a suggestion call reads, in characters. */
const MESSAGES = 4_000

/** How much of one message it reads. */
const MESSAGE = 600

/** How much of a tool's text a set-up step reads. */
const READ = 6_000

/** The most requests a set-up step makes. */
const SETUP_STEPS = 6

/** Where suggestion checks got to. Written only by the Familiar's suggestion task. */
const Suggestions = defineDocFamily<{ checked?: EntryId }, null>({
  kind: 'familiar.monitors.suggestions',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
})

/** A person's message, as a suggestion call reads it. */
type Said = { author: Author; room: RoomId; line: string; text: string }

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

/** A candidate's set-up step: who for, where, and what. */
type SetupInput = {
  familiar: FamiliarId
  room: RoomId
  creator: Author
  about: string
  quote: string
}

const finished = {
  status: 'terminal',
  outcome: { status: 'completed', result: null },
} as const

const aborted = {
  status: 'terminal',
  outcome: { status: 'aborted' },
} as const

/** The suggestion call's instructions. */
export const suggestionInstructions = (name: string) =>
  `You look out for the people ${name}, an assistant, works with. ${name} can read the things listed under "What ${name} can watch". You're given messages people sent.

If one shows a person clearly cares about the ongoing state of something ${name} can read, such as a tank that fills, a print under way or a door left open, and would want to hear when it changes, call \`watch_candidate\` once: what to keep an eye on, in a few words, and a quote copied exactly from their message. Never for what ${name} watches already or was stopped from watching, a question about how something is now, or a request that was simply carried out. Most messages have none: then answer "none".`

/** A set-up step's instructions. */
export const setupInstructions = (
  { name, persona }: { name: string; persona: string },
  { creator, about, quote }: Pick<SetupInput, 'creator' | 'about' | 'quote'>,
) =>
  `You are ${name}. ${persona}

You are setting up a monitor, and nobody sees this but its announce line. ${creator.name} cares about ${about} ("${quote}"). If a value you can read tells you this (a read-only tool, a webhook source or a resource below), watch it for them with \`watch\`: check what a tool returns first, read the one thing by its ID, and choose proactivity as they'd want it. You can only read here. If nothing you can read tells this, or you already watch it, call nothing and answer only "Nothing to watch."`

/** Only receives the candidate; the suggestion call ends with it. */
const candidateTool = {
  name: 'watch_candidate',
  description: 'The one thing a person would want watched.',
  parameters: schema.obj({
    about: schema.str({ description: 'A few words' }),
    quote: schema.str({ description: 'Copied exactly from their message.' }),
  }),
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

export type SetupOptions = {
  tools: Pick<ToolRunsApi, 'list' | 'read'>
  /** The MCP connections `familiar` uses, as of `tx`. */
  connections: (tx: Tx, familiar: FamiliarId) => Promise<string[]>
  /** What a Familiar's memory, and so these calls, run on. */
  memoryOf: (tx: Tx, record: FamiliarRecord) => Promise<ModelChoice>
  /** Runs a call with tools (see `createProactive`). */
  run: (call: ToolCall) => Promise<boolean>
  /** The webhook sources a Familiar may read, with their latest values. */
  sources: (
    familiar: FamiliarId,
  ) => Promise<{ id: string; name: string; value?: JsonValue }[]>
  /** The resources its connections let it subscribe to. */
  resources: (
    familiar: FamiliarId,
  ) => Promise<{ connection: string; uri: string; name?: string }[]>
  /** Creates an automatic monitor (see `addMonitor`), announcing it. */
  create: (
    familiar: FamiliarId,
    monitor: NewMonitor,
    announce: string,
  ) => Promise<{ monitor: Monitor; dryRun: DryRun }>
  timeZone: string
  now: () => number
}

export function createSetup(harness: Harness, options: SetupOptions) {
  /**
   * What `familiar` can watch, watches and stopped, in about `LISTED`
   * characters of titles; undefined when it can read nothing.
   */
  const summary = async (tx: Tx, familiar: FamiliarId) => {
    const connections = await options.connections(tx, familiar)
    const sources = await tx.doc(Sources)
    const readable = Object.values(sources.sources)
      .filter(({ id }) => granted(sources, id, familiar))
      .map(({ name }) => name)
    if (!connections.length && !readable.length) {
      return undefined
    }
    const own = await familiarDoc(tx, Monitors, familiar)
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
    return [
      `Can read: ${[
        ...(connections.length
          ? [`connections ${connections.join(', ')}`]
          : []),
        ...(readable.length ? [`webhooks ${readable.join(', ')}`] : []),
      ].join('; ')}.`,
      `Watches: ${watched || '(nothing)'}.`,
      ...(stopped ? [`Stopped, never to suggest again: ${stopped}.`] : []),
    ].join('\n')
  }

  /** The set-up step's input after its instructions: what it can read. */
  const readable = async (familiar: FamiliarId, watching: string) => {
    const [sources, resources] = await Promise.all([
      options.sources(familiar),
      options.resources(familiar).catch(() => []),
    ])
    const sourceLines = sources.map(
      ({ id, name, value }) =>
        `${name} (${id}): ${clip(JSON.stringify(value ?? null), 400)}`,
    )
    const resourceLines = resources.map(
      ({ connection, uri, name }) =>
        `${uri} on ${connection}${name ? ` (${name})` : ''}`,
    )
    return [
      watching,
      `Webhook sources: ${sourceLines.join('; ') || 'none'}.`,
      `Resources: ${resourceLines.join('; ') || 'none'}.`,
    ].join('\n')
  }

  /**
   * The tools a set-up step for `input` may call: its Familiar's connection
   * tools that only read and run unasked, through `tools.read`, which
   * checks that again as each runs, and `watch`, which ends the step.
   */
  const setupTools = async ({
    familiar,
    room,
    creator,
  }: SetupInput): Promise<CallTool[]> => {
    const readers = (await options.tools.list(familiar))
      .filter(
        ({ annotations, askBeforeRunning }) =>
          annotations?.readOnlyHint === true && !askBeforeRunning,
      )
      .map(({ name, description, parameters }): CallTool => ({
        tool: { name, description: description ?? name, parameters },
        run: async (args) => {
          const result = await options.tools.read({
            familiar,
            tool: name,
            args: args as JsonObject,
          })
          if (result.outcome !== 'read') {
            throw new Error(
              result.outcome === 'failed'
                ? (result.message ?? 'It failed.')
                : "It can't run here.",
            )
          }
          return clip(result.text, READ)
        },
      }))
    return [
      ...readers,
      {
        tool: {
          name: 'watch',
          description: WATCH_DESCRIPTION,
          parameters: watchParameters,
        },
        run: (args) =>
          watchFor(
            (monitor, announce) => options.create(familiar, monitor, announce),
            args as WatchArgs,
            room,
            creator,
          ),
        final: true,
      },
    ]
  }

  const SetupTask = defineTask<SetupInput, { phase: 'run' }, null>({
    name: SETUP_TASK,
    version: 1,
    initial: () => ({ phase: 'run' }),
    phases: {
      // A rerun after a crash asks again: a monitor it already wrote is
      // refused as watched (`addMonitor`), and the cap counts it twice.
      run: async (task, runtime, context) => {
        const { familiar } = task.input
        let read:
          | {
              name: string
              persona: string
              memory: ModelChoice
              watching: string
            }
          | undefined
        await runtime.commit(async (tx) => {
          const watching = await summary(tx, familiar)
          if (watching) {
            const record = await familiarRecord(tx, familiar)
            read = copy({
              name: record.name,
              persona: record.persona ?? defaultPersona,
              memory: await options.memoryOf(tx, record),
              watching,
            })
          }
          return undefined
        }, context)
        if (read) {
          await options.run({
            familiar,
            memory: read.memory,
            prompt: {
              system: setupInstructions(read, task.input),
              input: await readable(familiar, read.watching),
            },
            tools: await setupTools(task.input),
            steps: SETUP_STEPS,
            capped: true,
          })
        }
        return runtime.commit(() => finished, context)
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => aborted, context),
  })

  /**
   * Whether a candidate goes to a set-up step, in the commit `tx`: its room
   * still has the Familiar, and nothing it watches or stopped plainly has
   * its title. Saves a step; the write is checked by signal.
   */
  const admissible = async (tx: Tx, { familiar, room, about }: SetupInput) => {
    const record = (await tx.doc(Rooms)).rooms[room]
    if (!record || !membersOf(record).includes(familiar)) {
      return false
    }
    const own = await familiarDoc(tx, Monitors, familiar)
    return !(
      Object.values(own.monitors).some(({ notice }) =>
        sameThing(notice.title, about),
      ) || own.removed.some(({ title }) => sameThing(title, about))
    )
  }

  /** The set-up step for a call's candidate, if it rests on a person's words. */
  const setupFor = (
    familiar: FamiliarId,
    messages: readonly Said[],
    args: { about?: unknown; quote?: unknown },
  ): SetupInput | undefined => {
    const about = typeof args.about === 'string' ? args.about.trim() : ''
    const quote = typeof args.quote === 'string' ? args.quote.trim() : ''
    const found = quote
      ? messages.findLast(({ text }) =>
          normalized(text).includes(normalized(quote)),
        )
      : undefined
    return found && about
      ? {
          familiar,
          room: found.room,
          creator: found.author,
          about: clip(about, 80),
          quote: clip(quote, 300),
        }
      : undefined
  }

  const SuggestTask = defineTask<{ familiar: FamiliarId }, SuggestStep, null>({
    name: SUGGEST_TASK,
    version: 1,
    initial: () => ({ phase: 'wait' }),
    phases: {
      // Decided in one commit: finish, sleep until quiet, or check.
      wait: (task, runtime, context) =>
        runtime.commit(async (tx) => {
          const { familiar } = task.input
          if (!(await tx.doc(Familiars)).familiars[familiar]) {
            return finished
          }
          const state = await familiarDoc(tx, Suggestions, familiar)
          const rooms = await tx.doc(Rooms)
          const said: (Said & { at: number })[] = []
          let through: EntryId | undefined
          for await (const entry of entriesOf(tx, {
            conversationId: familiar,
            order: 'ascending',
            ...(state.checked !== undefined && {
              minEntryId: (state.checked + 1) as EntryId,
            }),
          })) {
            through = entry.id
            const message = entry.kind === MESSAGE_KIND && saidBy(entry)
            const room = (entry.data as InRoom | undefined)?.room
            if (message && message.role === 'person' && room !== undefined) {
              const text = clip(message.text, MESSAGE)
              said.push({
                author: message.author,
                room,
                at: message.at,
                text,
                line: `${message.author.name}, in ${placeOf(rooms, room)}, ${weekdayMinute(message.at, options.timeZone)}: ${text}`,
              })
            }
          }
          const watching = said.length ? await summary(tx, familiar) : undefined
          if (!watching) {
            if (through !== undefined) {
              state.checked = through
            }
            return finished
          }
          const quiet = said.at(-1)!.at + QUIET_MS
          if (options.now() < quiet) {
            return {
              status: 'sleeping',
              until: quiet,
              checkpoint: { phase: 'wait' },
            }
          }
          // The newest messages, up to `MESSAGES` characters.
          const messages: Said[] = []
          let left = MESSAGES
          for (const { at: _, ...message } of said.toReversed()) {
            left -= message.line.length
            if (left < 0) {
              break
            }
            messages.unshift(message)
          }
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
        }, context),

      suggest: async (task, runtime, context) => {
        const step = task.state.checkpoint
        if (step.phase !== 'suggest') {
          return
        }
        const { familiar } = task.input
        let args: { about?: unknown; quote?: unknown } | undefined
        await options.run({
          familiar,
          memory: step.memory,
          prompt: {
            system: suggestionInstructions(step.name),
            input: [
              'Messages, oldest first:',
              ...step.messages.map(({ line }) => line),
              '',
              `What ${step.name} can watch:`,
              step.watching,
            ].join('\n'),
          },
          tools: [
            {
              tool: candidateTool,
              run: async (given) => {
                args = given
                return 'Received.'
              },
              final: true,
            },
          ],
          steps: 1,
          capped: false,
        })
        await runtime.commit(async (tx) => {
          const setup = args && setupFor(familiar, step.messages, args)
          if (setup && (await admissible(tx, setup))) {
            await tx.createTask(SetupTask, setup, {
              ownership: { kind: 'conversation' },
              conversationId: familiar,
              background: true,
            })
          }
          // What was checked and its one set-up step, in one commit.
          ;(await familiarDoc(tx, Suggestions, familiar)).checked = step.through
          return { status: 'running', checkpoint: { phase: 'wait' } }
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

  return { tasks: [SuggestTask, SetupTask], hook: afterAnswer }
}
