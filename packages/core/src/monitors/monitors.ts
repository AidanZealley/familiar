import type { JsonValue } from '@earendil-works/chord/json'
import {
  defineDocFamily,
  type JsonObject,
  type Tx,
} from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import { mcpServerOfTool, mcpToolName } from '../mcp/connection.ts'
import { membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import {
  familiarDoc,
  Familiars,
  type FamiliarId,
} from '../workspace/familiars.ts'
import {
  conditionProblem,
  signalsIn,
  usesChanged,
  type Condition,
} from './conditions.ts'
import { granted, signalKey, Sources, type SignalRef } from './sources.ts'

/** How proactively the person is told: delivery only, never the notice's look. */
export const PROACTIVITY = ['quiet', 'notify', 'follow-up'] as const
export type Proactivity = (typeof PROACTIVITY)[number]

/** A fixed vocabulary, so context rules can't miss a tag a model spelt differently. */
export const TAGS = [
  'safety',
  'security',
  'appliance',
  'device',
  'info',
] as const
export type Tag = (typeof TAGS)[number]

/** A pre-filled call of one of the Familiar's tools, fixed when written. */
export type MonitorAction = {
  label: string
  /** What the button says once it ran, such as "Paused". */
  done?: string
  tool: string
  args: JsonObject
  /**
   * Its tool said it was destructive (`destructiveHint`) when the monitor
   * was written, so its button takes a second tap. Set by `create`, never
   * by whoever writes the monitor.
   */
  destructive?: true
}

/**
 * What a Familiar keeps an eye on for people: a condition over signals,
 * and what to tell them when it holds. Addressed by its globally unique
 * ID, and recording its Familiar, room and people, so a later change of
 * scope is a filter, not a migration.
 */
export type Monitor = {
  id: string
  familiar: FamiliarId
  /** Where its notices go: the room it came from. */
  room: RoomId
  /** Who it's for, by host author ID. */
  people: string[]
  creator?: Author
  /** The values it reads, by names its conditions use. */
  signals: Record<string, SignalRef>
  /** Fires when this holds, for `for` ms if given. */
  when: Condition
  /** How long `when` must hold before it fires, in ms; absorbs flapping. */
  for?: number
  /** Resolves the occurrence when this holds; default, when `when` doesn't. */
  resolved?: Condition
  /** Signals read only for context, never to fire or resolve. */
  context: string[]
  notice: { title: string; text: string }
  actions: MonitorAction[]
  /**
   * A read-only tool whose result's first image each notice shows, taken
   * as it's delivered, such as a webcam's snapshot.
   */
  picture?: { tool: string; args: JsonObject }
  proactivity: Proactivity
  tags: Tag[]
  created: number
  /**
   * It fired, or a person changed its proactivity: it is never retired
   * for going unused. Set in the commit that does either; never unset.
   */
  used?: true
}

/** What a removal leaves, so automatic creation never brings back one stopped. */
export type RemovedMonitor = {
  id: string
  title: string
  /** Its `when` signals' keys. */
  signals: string[]
  removed: number
}

export type MonitorsState = {
  /** By ID. */
  monitors: Record<string, Monitor>
  /** The latest removals, oldest first. */
  removed: RemovedMonitor[]
}

/** A Familiar's monitors. Written only by the monitor operations. */
export const Monitors = defineDocFamily<MonitorsState, null>({
  kind: 'familiar.monitors',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({ monitors: {}, removed: [] }),
  checkpointWhen: () => true, // small: always store it whole
})

/** A change the rules refuse; nothing was changed. */
export class MonitorError extends Error {}

export const MONITOR_LIMITS = {
  /** Per Familiar: each is evaluated on every change and stored whole. */
  monitors: 50,
  signals: 10,
  actions: 2,
  people: 20,
  title: 120,
  text: 1_000,
  label: 40,
  path: 200,
  /** The longest `for`: a week. */
  for: 7 * 24 * 60 * 60 * 1000,
  /** Removal records kept per Familiar. */
  removed: 100,
} as const

/** How long a monitor that is never used lasts before it retires. */
export const RETIRE_AFTER_MS = 30 * 24 * 60 * 60 * 1000

const SIGNAL_NAME = /^[a-z][a-z0-9_]{0,31}$/

export type NewMonitor = Omit<
  Monitor,
  'id' | 'familiar' | 'created' | 'used' | 'context' | 'actions' | 'tags'
> & {
  context?: string[]
  actions?: MonitorAction[]
  tags?: Tag[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown, length: number) =>
  typeof value === 'string' && !!value.trim() && value.length <= length

function refProblem(name: string, ref: unknown) {
  if (!isObject(ref) || typeof ref.path !== 'string') {
    return `Signal ${name} needs a path ('' for the whole value).`
  }
  if (ref.path.length > MONITOR_LIMITS.path) {
    return `Keep signal ${name}'s path to ${MONITOR_LIMITS.path} characters.`
  }
  // A list's order changes as things are added, so a position can come to
  // mean another thing without anyone noticing.
  if (ref.path.split('.').some((part) => /^\d+$/.test(part))) {
    return `Signal ${name}'s path picks a place in a list, which can come to mean something else. Read the one thing directly instead, such as with a tool that takes its ID.`
  }
  const webhook = typeof ref.source === 'string' && !('tool' in ref)
  const polled =
    typeof ref.tool === 'string' && isObject(ref.args) && !('source' in ref)
  return webhook || polled
    ? undefined
    : `Signal ${name} is { source, path } or { tool, args, path }.`
}

/**
 * Why `monitor` can't be written as it is, from its own fields; undefined
 * if it can. What depends on the workspace is checked in `addMonitor`.
 */
export function monitorProblem(monitor: NewMonitor): string | undefined {
  const { signals, when, resolved, notice, people } = monitor
  if (!isObject(signals)) {
    return 'Give the signals it reads, by name.'
  }
  const names = Object.keys(signals)
  if (names.length === 0 || names.length > MONITOR_LIMITS.signals) {
    return `Give between 1 and ${MONITOR_LIMITS.signals} signals.`
  }
  for (const name of names) {
    if (!SIGNAL_NAME.test(name)) {
      return `Name signals in lower case, such as tank_level: not ${name}.`
    }
    const problem = refProblem(name, signals[name])
    if (problem) {
      return problem
    }
  }
  const known = new Set(names)
  const problem =
    conditionProblem(when, known) ??
    (resolved === undefined ? undefined : conditionProblem(resolved, known))
  if (problem) {
    return problem
  }
  if (monitor.for !== undefined) {
    if (
      !Number.isSafeInteger(monitor.for) ||
      monitor.for < 0 ||
      monitor.for > MONITOR_LIMITS.for
    ) {
      return 'for is a whole number of ms, at most a week.'
    }
    if (monitor.for > 0 && usesChanged(when)) {
      return "changed holds only at the moment of a change, so it can't hold for a while: drop for."
    }
  }
  const context = monitor.context ?? []
  if (!Array.isArray(context) || context.some((name) => !known.has(name))) {
    return 'context lists names from signals.'
  }
  // Context is only read to judge a notice, never to fire or resolve one.
  const conditions = new Set([
    ...signalsIn(when),
    ...(resolved === undefined ? [] : signalsIn(resolved)),
  ])
  const both = context.find((name) => conditions.has(name))
  if (both) {
    return `${both} is in when or resolved, so it can't be context too: context is only read to judge the notice.`
  }
  if (
    !isObject(notice) ||
    !text(notice.title, MONITOR_LIMITS.title) ||
    !text(notice.text, MONITOR_LIMITS.text)
  ) {
    return `A notice has a title of at most ${MONITOR_LIMITS.title} characters and text of at most ${MONITOR_LIMITS.text}.`
  }
  const actions = monitor.actions ?? []
  if (
    !Array.isArray(actions) ||
    actions.length > MONITOR_LIMITS.actions ||
    actions.some(
      (action) =>
        !isObject(action) ||
        !text(action.label, MONITOR_LIMITS.label) ||
        (action.done !== undefined &&
          !text(action.done, MONITOR_LIMITS.label)) ||
        typeof action.tool !== 'string' ||
        !isObject(action.args),
    )
  ) {
    return `Give at most ${MONITOR_LIMITS.actions} actions, each { label, done?, tool, args }, labels of at most ${MONITOR_LIMITS.label} characters.`
  }
  const { picture } = monitor
  if (
    picture !== undefined &&
    (!isObject(picture) ||
      typeof picture.tool !== 'string' ||
      !isObject(picture.args))
  ) {
    return 'A picture is { tool, args }: a read-only tool that returns an image.'
  }
  if (!PROACTIVITY.includes(monitor.proactivity)) {
    return `proactivity is one of ${PROACTIVITY.join(', ')}.`
  }
  const tags = monitor.tags ?? []
  if (!Array.isArray(tags) || tags.some((tag) => !TAGS.includes(tag))) {
    return `Tags come from ${TAGS.join(', ')}.`
  }
  if (
    !Array.isArray(people) ||
    people.length === 0 ||
    people.length > MONITOR_LIMITS.people ||
    people.some((person) => typeof person !== 'string' || !person)
  ) {
    return 'Name the people it is for, by ID.'
  }
  return undefined
}

/**
 * The keys of the signals `monitor` fires on: what it holds for its
 * people. Losing a webhook source removes the monitors that read it
 * (`removeReaders`), which frees them for another Familiar.
 */
export const heldSignals = (monitor: Monitor) =>
  [...new Set(signalsIn(monitor.when))].map((name) =>
    signalKey(monitor.signals[name]!),
  )

/** Whether `familiar` uses the MCP connection `connection` as of `tx`. */
export type Uses = (
  tx: Tx,
  familiar: FamiliarId,
  connection: string,
) => Promise<boolean>

/**
 * Adds a monitor for `familiar`, or throws a MonitorError saying why not:
 * its room, its webhook sources, the connections its tools come from and
 * the one-Familiar-per-signal-per-person rule are checked here, and for an
 * `automatic` one (a set-up turn's), that none of this Familiar's monitors
 * for its people holds one of its signals and no removal record names one.
 * All in the same
 * commit, which pi-durable runs alone, so two Familiars can't claim a
 * signal at once and no source or connection is lost between the check
 * and the write. Every fact about its tools is settled here.
 */
export async function addMonitor(
  tx: Tx,
  familiar: FamiliarId,
  monitor: NewMonitor,
  now: number,
  uses: Uses,
  automatic = false,
): Promise<Monitor> {
  const record = (await tx.doc(Rooms)).rooms[monitor.room]
  if (!record || !membersOf(record).includes(familiar)) {
    throw new MonitorError('Its room must be one the Familiar is in.')
  }
  const sources = await tx.doc(Sources)
  for (const ref of Object.values(monitor.signals)) {
    if ('source' in ref && !granted(sources, ref.source, familiar)) {
      throw new MonitorError(`No source ${ref.source} this Familiar can read.`)
    }
  }
  // The reverse of what `removeReaders` checks, so what it would remove
  // can't be added.
  const tools = [
    ...Object.values(monitor.signals).flatMap((ref) =>
      'tool' in ref ? [ref.tool] : [],
    ),
    ...(monitor.picture ? [monitor.picture.tool] : []),
  ]
  for (const tool of tools) {
    const connection = mcpServerOfTool(tool)
    if (!connection || !(await uses(tx, familiar, connection))) {
      throw new MonitorError(
        `${tool} isn't from a connection this Familiar uses.`,
      )
    }
  }
  const own = await familiarDoc(tx, Monitors, familiar)
  if (Object.keys(own.monitors).length >= MONITOR_LIMITS.monitors) {
    throw new MonitorError(
      `There are already ${MONITOR_LIMITS.monitors} monitors, the most a Familiar keeps. Remove one first.`,
    )
  }

  const added: Monitor = {
    id: crypto.randomUUID(),
    familiar,
    room: monitor.room,
    people: [...new Set(monitor.people)],
    ...(monitor.creator && { creator: monitor.creator }),
    signals: monitor.signals,
    when: monitor.when,
    ...(monitor.for && { for: monitor.for }),
    ...(monitor.resolved && { resolved: monitor.resolved }),
    context: monitor.context ?? [],
    notice: { title: monitor.notice.title.trim(), text: monitor.notice.text },
    actions: (monitor.actions ?? []).map(
      ({ label, done, tool, args, destructive }) => ({
        label: label.trim(),
        ...(done !== undefined && { done: done.trim() }),
        tool,
        args,
        ...(destructive && { destructive }),
      }),
    ),
    ...(monitor.picture && { picture: monitor.picture }),
    proactivity: monitor.proactivity,
    tags: [...new Set(monitor.tags ?? [])],
    created: now,
  }

  const held = new Set(heldSignals(added))
  // Made from memory, never asked for: it may not watch what this Familiar
  // already watches for them, or bring back what was stopped.
  if (automatic) {
    const covered = Object.values(own.monitors).find(
      (monitor) =>
        monitor.people.some((person) => added.people.includes(person)) &&
        heldSignals(monitor).some((key) => held.has(key)),
    )
    if (covered) {
      throw new MonitorError(
        `You already keep an eye on that ("${covered.notice.title}"): change nothing.`,
      )
    }
    const stopped = own.removed.find(({ signals }) =>
      signals.some((key) => held.has(key)),
    )
    if (stopped) {
      throw new MonitorError(
        `Watching "${stopped.title}" was stopped, so don't watch it again unasked.`,
      )
    }
  }
  const { familiars } = await tx.doc(Familiars)
  for (const [id, other] of Object.entries(familiars)) {
    if (Number(id) === familiar) {
      continue
    }
    const theirs = await familiarDoc(tx, Monitors, Number(id) as FamiliarId)
    const clash = Object.values(theirs.monitors).find(
      (monitor) =>
        monitor.people.some((person) => added.people.includes(person)) &&
        heldSignals(monitor).some((key) => held.has(key)),
    )
    if (clash) {
      throw new MonitorError(
        `${other.name} already keeps an eye on that for them ("${clash.notice.title}"), so don't add another.`,
      )
    }
  }

  own.monitors[added.id] = added
  return added
}

/** `state`'s monitor `id`, or a MonitorError if there's none. */
export function monitorOf(state: MonitorsState, id: string) {
  const monitor = state.monitors[id]
  if (!monitor) {
    throw new MonitorError(`No monitor ${id}.`)
  }
  return monitor
}

/** What a step down in proactivity did: quieter, or nothing, so ask whether to stop. */
export type SeeLess =
  | { outcome: 'quieter'; was: Proactivity; now: Proactivity }
  | { outcome: 'ask' }

/**
 * One step down: follow-up → notify → quiet. Quiet is the bottom: it changes
 * nothing, and the person is asked whether to stop watching, never stopped
 * for. A step marks the monitor used.
 */
export function seeLess(monitor: Monitor): SeeLess {
  const was = monitor.proactivity
  const now = PROACTIVITY[PROACTIVITY.indexOf(was) - 1]
  if (!now) {
    return { outcome: 'ask' }
  }
  monitor.proactivity = now
  monitor.used = true
  return { outcome: 'quieter', was, now }
}

/** Sets proactivity, such as undoing a step down; marks the monitor used. */
export function setProactivity(monitor: Monitor, proactivity: Proactivity) {
  if (!PROACTIVITY.includes(proactivity)) {
    throw new MonitorError(`proactivity is one of ${PROACTIVITY.join(', ')}.`)
  }
  monitor.proactivity = proactivity
  monitor.used = true
}

/** Removes a monitor, leaving a record of it; throws a MonitorError if there's none. */
export function removeMonitor(state: MonitorsState, id: string, now: number) {
  const monitor = monitorOf(state, id)
  delete state.monitors[id]
  state.removed = [
    ...state.removed,
    {
      id,
      title: monitor.notice.title,
      signals: [...new Set(signalsIn(monitor.when))].map((name) =>
        signalKey(monitor.signals[name]!),
      ),
      removed: now,
    },
  ].slice(-MONITOR_LIMITS.removed)
}

/** What a monitor can lose access to: a webhook source, or a connection. */
export type Reads = { source: string } | { connection: string }

/** Whether `monitor` reads through `reads`: its signals or its picture. */
const readsThrough = (monitor: Monitor, reads: Reads) => {
  if ('source' in reads) {
    return Object.values(monitor.signals).some(
      (ref) => 'source' in ref && ref.source === reads.source,
    )
  }
  const prefix = mcpToolName(reads.connection, '')
  return [
    ...Object.values(monitor.signals),
    ...(monitor.picture ? [monitor.picture] : []),
  ].some((ref) => 'tool' in ref && ref.tool.startsWith(prefix))
}

/**
 * Removes, with a record each, the monitors of `familiars` that read
 * through `reads`: what losing a webhook source or a connection means, in
 * the commit that loses it, so granting it again brings nothing back.
 */
export async function removeReaders(
  tx: Tx,
  reads: Reads,
  familiars: readonly FamiliarId[],
  now: number,
) {
  const registry = (await tx.doc(Familiars)).familiars
  for (const familiar of familiars) {
    if (!registry[familiar]) {
      continue
    }
    const state = await familiarDoc(tx, Monitors, familiar)
    for (const monitor of Object.values(state.monitors)) {
      if (readsThrough(monitor, reads)) {
        removeMonitor(state, monitor.id, now)
      }
    }
  }
}

/** One firing of a monitor, from fire to resolve. */
export type Occurrence = {
  id: string
  firedAt: number
  /** Every signal's value when it fired; null where unknown. */
  values: Record<string, JsonValue>
}

/** Where a monitor is between evaluations; absent is inactive. */
export type MonitorState =
  | { status: 'pending'; since: number }
  | { status: 'firing'; occurrence: Occurrence }
