import * as schema from '@earendil-works/pi-schema'
import type { JsonValue } from '@earendil-works/chord/json'
import type { JsonObject } from '@earendil-works/pi-durable'
import type { InRoom } from '../conversation/message.ts'
import type { RoomId } from '../rooms/rooms.ts'
import { callInput, defineTool, familiar } from '../tools.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { Condition } from './conditions.ts'
import {
  MONITOR_LIMITS,
  PROACTIVITY,
  type Monitor,
  type MonitorState,
  type NewMonitor,
  type SeeLess,
} from './monitors.ts'
import { signalKey, type SignalRef } from './sources.ts'
import type { DryRun, MonitorView } from './index.ts'

/** What the tools need of monitors, for the Familiar whose chat calls them. */
export type MonitorToolsApi = {
  create(
    familiar: FamiliarId,
    monitor: NewMonitor,
    announce: string,
  ): Promise<{ monitor: Monitor; dryRun: DryRun }>
  list(familiar: FamiliarId): Promise<MonitorView[]>
  remove(familiar: FamiliarId, id: string): Promise<void>
  seeLess(familiar: FamiliarId, id: string): Promise<SeeLess>
  /** The webhook sources it may read, with their latest values. */
  sources(
    familiar: FamiliarId,
  ): Promise<{ id: string; name: string; value?: JsonValue }[]>
}

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

/** How much of a source's latest value `monitors__list` shows. */
const VALUE_PREVIEW = 6_000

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

const object = schema.unsafe<JsonObject>({ type: 'object' })

const signal = schema.obj({
  source: schema.opt(schema.str({ description: 'Webhook source ID' })),
  tool: schema.opt(schema.str({ description: 'Or a read-only tool' })),
  args: schema.opt(object),
  path: schema.str({ description: "Dot path, such as a.b.0; '' for all" }),
})

const condition = schema.unsafe<Condition>({ type: 'object' })

/** The code-mode namespace the monitor tools are called through. */
export const MONITORS_NAMESPACE = {
  name: 'monitors',
  description:
    'Tell people when something happens, with no model: tools.monitors__watch posts your notice here when a condition over live values holds; tools.monitors__list, tools.monitors__see_less, tools.monitors__stop. describeTool() before watching.',
}

/**
 * monitors__watch, monitors__list and monitors__stop, called from code
 * only: their declarations would cost every request.
 */
export function monitorTools(api: MonitorToolsApi) {
  const watch = defineTool({
    name: 'monitors__watch',
    callers: ['tools'],
    description: `Tell the person when something happens (a tank full, a print failing), with no model: when the condition holds, your notice is posted here. Values come from a webhook source (monitors__list) or a read-only tool, polled each minute; check what they return first, and read one thing by its ID: a path can't pick a place in a list. Conditions: {all:[…]}, {any:[…]}, {not:…}, or {signal, is|above|below: value} or {signal, changed: true}, signal being a name in signals. announce is posted as a card now: don't repeat it. One Familiar watches a signal per person: if another does, tell them.`,
    parameters: schema.obj({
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
    }),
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
      const { announce, for_seconds, signals, ...rest } = args
      const { monitor, dryRun } = await api.create(
        owner,
        {
          ...rest,
          signals: signals as Record<string, SignalRef>,
          ...(for_seconds !== undefined && {
            for: Math.round(for_seconds * 1000),
          }),
          notice: { title: args.title, text: args.text },
          room: room as RoomId,
          people: [creator.id],
          creator,
        } as NewMonitor,
        announce,
      )
      const holds =
        dryRun.when === null ? 'unknown yet' : dryRun.when ? 'yes' : 'no'
      return text(
        `Watching as ${monitor.id}. Values now: ${JSON.stringify(dryRun.values)}. Does when hold now: ${holds}. If a value is null, the path or source is likely wrong: stop it (monitors__stop) and try again.`,
      )
    },
  })

  const list = defineTool({
    name: 'monitors__list',
    callers: ['tools'],
    description:
      'Your monitors, with their IDs, where each is and what it reads, and the webhook sources you can read with their latest values.',
    parameters: schema.obj({}),
    replay: 'safe',
    execute: async (_args, _tool, context) => {
      const owner = await familiar(context).familiarId()
      const monitors = await api.list(owner)
      const sources = await api.sources(owner)
      const preview = (value: JsonValue | undefined) => {
        if (value === undefined) {
          return 'no value yet'
        }
        const json = JSON.stringify(value)
        return json.length > VALUE_PREVIEW
          ? `${json.slice(0, VALUE_PREVIEW)}…`
          : json
      }
      return text(
        [
          monitors.length ? monitors.map(describe).join('\n') : 'No monitors.',
          sources.length
            ? `Webhook sources:\n${sources
                .map(
                  ({ id, name, value }) => `${id} (${name}): ${preview(value)}`,
                )
                .join('\n')}`
            : 'No webhook sources.',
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

  return [watch, list, less, stop]
}
