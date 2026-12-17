import * as schema from '@earendil-works/pi-schema'
import type { JsonValue } from '@earendil-works/chord/json'
import type { JsonObject } from '@earendil-works/pi-durable'
import type { Author, InRoom } from '../conversation/message.ts'
import type { SubscribableResource } from '../mcp/subscriptions.ts'
import type { RoomId } from '../rooms/rooms.ts'
import { callInput, defineTool, familiar } from '../tools.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { Condition } from './conditions.ts'
import {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  TAGS,
  type Monitor,
  type MonitorState,
  type NewMonitor,
  type SeeLess,
} from './monitors.ts'
import { signalKey, type SignalRef } from './sources.ts'
import type { DryRun, MonitorView, SourceHealth } from './index.ts'

/** A signal one of a Familiar's monitors reads, and its value now. */
export type ContextSignal = {
  key: string
  /** What its monitors call it. */
  names: string[]
  /** Absent while unknown. */
  value?: JsonValue
  health?: SourceHealth['status']
}

/** What the tools need of monitors, for the Familiar whose chat calls them. */
export type MonitorToolsApi = {
  create(
    familiar: FamiliarId,
    monitor: NewMonitor,
    announce: string,
    by: 'chat' | 'asked',
  ): Promise<{ monitor: Monitor; dryRun: DryRun }>
  list(familiar: FamiliarId): Promise<MonitorView[]>
  remove(familiar: FamiliarId, id: string): Promise<void>
  seeLess(familiar: FamiliarId, id: string): Promise<SeeLess>
  /** The signals its monitors read, with their values now. */
  context(familiar: FamiliarId): Promise<ContextSignal[]>
  /** The webhook sources it may read, with their latest values. */
  sources(
    familiar: FamiliarId,
  ): Promise<{ id: string; name: string; value?: JsonValue }[]>
  /** The resources its connections let it subscribe to. */
  resources(
    familiar: FamiliarId,
  ): Promise<(SubscribableResource & { connection: string })[]>
}

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

/** How much of a source's latest value `monitors__list` shows. */
const VALUE_PREVIEW = 6_000

/** How much of each signal's value the context summary shows. */
const SUMMARY_PREVIEW = 200

const preview = (value: JsonValue | undefined, length: number) => {
  if (value === undefined) {
    return 'unknown'
  }
  const json = JSON.stringify(value)
  return json.length > length ? `${json.slice(0, length)}…` : json
}

const stateOf = (state: MonitorState | undefined) =>
  state === undefined
    ? 'watching'
    : state.status === 'pending'
      ? `holding since ${new Date(state.since).toISOString()}`
      : `fired at ${new Date(state.occurrence.firedAt).toISOString()}`

const describe = ({ id, notice, signals, state, proactivity }: MonitorView) =>
  `${id}: ${notice.title} (${stateOf(state)}, ${proactivity}); signals ${Object.entries(
    signals,
  )
    .map(([name, ref]) => `${name} = ${signalKey(ref)}`)
    .join(', ')}`

/** The watch parameter a monitor's field is written as, where it differs. */
const PARAMETER: Record<string, string> = {
  for: 'for_seconds',
  'notice.title': 'title',
  'notice.text': 'text',
}

/**
 * Runs `create`, turning a refusal into one error listing every problem
 * by the parameter it's in, so the model can fix them all in one retry.
 */
async function refusedAs<T>(create: () => Promise<T>) {
  try {
    return await create()
  } catch (error) {
    if (!(error instanceof MonitorError)) {
      throw error
    }
    const lines = error.problems.map(({ path, message }) => {
      const field = PARAMETER[path] ?? path
      return field ? `- ${field}: ${message}` : `- ${message}`
    })
    throw new Error(
      `Not watching. Fix ${lines.length === 1 ? 'this' : `all ${lines.length}`} and call again:\n${lines.join('\n')}`,
      { cause: error },
    )
  }
}

const object = schema.unsafe<JsonObject>({ type: 'object' })

const signal = schema.obj({
  source: schema.opt(schema.str({ description: 'Webhook source ID' })),
  tool: schema.opt(schema.str({ description: 'Or a read-only tool' })),
  args: schema.opt(object),
  resource: schema.opt(
    schema.str({ description: 'Or a resource URI, with its connection' }),
  ),
  connection: schema.opt(schema.str()),
  path: schema.str({ description: "Dot path, such as a.b; '' for all" }),
})

const condition = schema.unsafe<Condition>({ type: 'object' })

/** The code-mode namespace the monitor tools are called through. */
export const MONITORS_NAMESPACE = {
  name: 'monitors',
  description:
    'Post a notice here when a condition over live values holds: tools.monitors__watch (describeTool() first), tools.monitors__list, tools.monitors__context (current values), tools.monitors__see_less, tools.monitors__stop.',
}

/** monitors__watch's description, for every caller that offers it. */
export const WATCH_DESCRIPTION = `Tell the person when something happens (a tank full, a print failing): when the condition holds, your notice is posted here. Values come from a webhook source or a resource (both in monitors__list; a resource's changes arrive as they happen, so prefer one), or a read-only tool, polled each minute; check what they return first, and read one thing by its ID: a path can't pick a place in a list. Conditions: {all:[…]}, {any:[…]}, {not:…}, or {signal, is|above|below: value} or {signal, changed: true}, signal being a name in signals. announce is posted as a card now: don't repeat it. One Familiar watches a signal per person: if another does, tell them.`

/** A watch's fields, for every caller that offers one. */
const watchFields = {
  title: schema.str({ description: 'A few words: Dehumidifier tank' }),
  text: schema.str({ description: 'The notice, short, for when it fires' }),
  announce: schema.str({
    description: "One line now: I'll keep an eye on the tank.",
  }),
  signals: schema.map(signal, { description: 'By lower-case name' }),
  when: condition,
  for_seconds: schema.opt(
    schema.num({ description: 'How long when must hold' }),
  ),
  resolved: schema.opt(condition),
  actions: schema.opt(
    schema.arr(
      schema.obj({
        label: schema.str(),
        done: schema.opt(schema.str({ description: 'Once run: Paused' })),
        tool: schema.str(),
        args: object,
      }),
      {
        description: `Up to ${MONITOR_LIMITS.actions} buttons that call your tools`,
      },
    ),
  ),
  picture: schema.opt(
    schema.obj(
      { tool: schema.str(), args: object },
      { description: 'A read-only tool returning an image' },
    ),
  ),
  proactivity: schema.oneOf(PROACTIVITY, {
    description: 'quiet: room only; notify; follow-up: must not be missed',
  }),
  tags: schema.opt(schema.arr(schema.oneOf(TAGS))),
  context: schema.opt(
    schema.arr(schema.str(), {
      description:
        'Names in signals read only to judge the notice when it fires, never to fire or resolve, such as presence',
    }),
  ),
  once: schema.opt(
    schema.bool({
      description:
        'Stop watching after the first notice: tell me when the print is done',
    }),
  ),
  until: schema.opt(
    schema.str({ description: 'Stop watching at this ISO time' }),
  ),
}

/** An automatic monitor's watch: never asked for. */
export const watchParameters = schema.obj(watchFields)

/** monitors__watch's parameters: in chat, a person may have asked. */
const chatWatchParameters = schema.obj({
  ...watchFields,
  asked: schema.opt(
    schema.bool({
      description: 'They asked for this in their message just now',
    }),
  ),
})

/** What monitors__watch is called with. */
export type WatchArgs = schema.Static<typeof chatWatchParameters>

/**
 * Creates the monitor `args` describe, in `room` for `creator`, through
 * `create`, and says what it watches now; a refusal throws with every
 * problem by the parameter it's in.
 */
export async function watchFor(
  create: (
    monitor: NewMonitor,
    announce: string,
  ) => Promise<{ monitor: Monitor; dryRun: DryRun }>,
  args: WatchArgs,
  room: RoomId,
  creator: Author,
) {
  const {
    announce,
    for_seconds,
    signals,
    once,
    until,
    asked: _,
    ...rest
  } = args
  const ends = once ? 'first' : until ? Date.parse(until) : undefined
  const { monitor, dryRun } = await refusedAs(() =>
    create(
      {
        ...rest,
        signals: signals as Record<string, SignalRef>,
        ...(for_seconds !== undefined && {
          for: Math.round(for_seconds * 1000),
        }),
        ...(ends !== undefined && { ends: Number.isNaN(ends) ? -1 : ends }),
        notice: { title: args.title, text: args.text },
        room,
        people: [creator.id],
        creator,
      } as NewMonitor,
      announce,
    ),
  )
  const holds =
    dryRun.when === null ? 'unknown yet' : dryRun.when ? 'yes' : 'no'
  return `Watching as ${monitor.id}. Values now: ${JSON.stringify(dryRun.values)}. Does when hold now: ${holds}. A null value is null or not available yet (no value from its source, its connection down, or a failed read): if the source is wrong, stop it (monitors__stop).`
}

/**
 * monitors__watch, monitors__list and monitors__stop, called from code
 * only: their declarations would cost every request.
 */
export function monitorTools(api: MonitorToolsApi) {
  const watch = defineTool({
    name: 'monitors__watch',
    callers: ['tools'],
    description: WATCH_DESCRIPTION,
    parameters: chatWatchParameters,
    // It posts its announcement as it creates, so a rerun could do both twice.
    replay: 'unsafe',
    execute: async (args, tool, context) => {
      const services = familiar(context)
      const owner = await services.familiarId()
      const creator = await services.author()
      const room = await tool.commit(
        async (tx) =>
          ((await callInput(tx, tool.taskId))?.data as InRoom | undefined)
            ?.room,
        context,
      )
      if (room === undefined || !creator) {
        throw new Error('A monitor is made in a room, for someone in it.')
      }
      return text(
        await watchFor(
          (monitor, announce) =>
            api.create(
              owner,
              monitor,
              announce,
              args.asked === true ? 'asked' : 'chat',
            ),
          args,
          room as RoomId,
          creator,
        ),
      )
    },
  })

  const context = defineTool({
    name: 'monitors__context',
    callers: ['tools'],
    description:
      'The values your monitors read now: every signal in short, or one at length by its key.',
    parameters: schema.obj({
      signal: schema.opt(schema.str({ description: 'A key from the summary' })),
    }),
    replay: 'safe',
    execute: async ({ signal }, _tool, context) => {
      const owner = await familiar(context).familiarId()
      const signals = await api.context(owner)
      if (signal !== undefined) {
        const found = signals.find(({ key }) => key === signal)
        return text(
          found
            ? `${found.key}: ${preview(found.value, VALUE_PREVIEW)}`
            : `No signal ${signal} among your monitors'.`,
        )
      }
      return text(
        signals.length
          ? signals
              .map(
                ({ key, names, value, health }) =>
                  `${key} (${names.join(', ')}${health && health !== 'ok' ? `; ${health}` : ''}): ${preview(value, SUMMARY_PREVIEW)}`,
              )
              .join('\n')
          : 'Your monitors read no signals yet.',
      )
    },
  })

  const list = defineTool({
    name: 'monitors__list',
    callers: ['tools'],
    description:
      'Your monitors, with their IDs, where each is and what it reads; the webhook sources you can read with their latest values; and the resources you can subscribe to.',
    parameters: schema.obj({}),
    replay: 'safe',
    execute: async (_args, _tool, context) => {
      const owner = await familiar(context).familiarId()
      const monitors = await api.list(owner)
      const sources = await api.sources(owner)
      const resources = await api.resources(owner)
      return text(
        [
          monitors.length ? monitors.map(describe).join('\n') : 'No monitors.',
          sources.length
            ? `Webhook sources:\n${sources
                .map(
                  ({ id, name, value }) =>
                    `${id} (${name}): ${value === undefined ? 'no value yet' : preview(value, VALUE_PREVIEW)}`,
                )
                .join('\n')}`
            : 'No webhook sources.',
          resources.length
            ? `Resources ({ connection, resource }):\n${resources
                .map(
                  ({ connection, uri, name, description }) =>
                    `${connection} ${uri} (${name}${description ? `: ${description}` : ''})`,
                )
                .join('\n')}`
            : 'No resources to subscribe to.',
        ].join('\n\n'),
      )
    },
  })

  const stop = defineTool({
    name: 'monitors__stop',
    callers: ['tools'],
    description: 'Remove one of your monitors by its ID.',
    parameters: schema.obj({ id: schema.str() }),
    replay: 'safe',
    execute: async ({ id }, _tool, context) => {
      const owner = await familiar(context).familiarId()
      // Already gone is what a rerun finds.
      if ((await api.list(owner)).some((monitor) => monitor.id === id)) {
        await api.remove(owner, id)
      }
      return text(`Stopped watching ${id}.`)
    },
  })

  const less = defineTool({
    name: 'monitors__see_less',
    callers: ['tools'],
    description:
      'When they\'d hear less of one of your monitors ("not every time"): one step down, follow-up → notify → quiet, by its ID.',
    parameters: schema.obj({ id: schema.str() }),
    // A rerun would step down twice.
    replay: 'unsafe',
    execute: async ({ id }, _tool, context) => {
      const owner = await familiar(context).familiarId()
      const stepped = await api.seeLess(owner, id)
      return text(
        stepped.outcome === 'quieter'
          ? `Now ${stepped.now} (was ${stepped.was}).`
          : "It's already quiet: ask them whether to stop watching it (monitors__stop). Don't stop it unasked.",
      )
    },
  })

  return [watch, list, context, less, stop]
}
