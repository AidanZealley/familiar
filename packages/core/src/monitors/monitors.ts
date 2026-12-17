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
  conditionProblems,
  pick,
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
   * When it ends by itself: after its first notice (`'first'`, for "tell me
   * when the print's done"), or at a time in ms. Absent, it lasts until
   * someone stops it. Ending leaves no removal record.
   */
  ends?: 'first' | number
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

/**
 * One thing wrong with a monitor: a short code, the field it belongs to,
 * as a path such as `signals.tank.path`, `when.all[0]` or `actions[1].args`
 * ('' for the monitor as a whole), and what to do about it.
 */
export type MonitorProblem = {
  code:
    | 'shape'
    | 'limit'
    | 'name'
    | 'list_index'
    | 'unknown_signal'
    | 'conflict'
    | 'access'
    | 'unknown_tool'
    | 'args'
    | 'taken'
    | 'path_not_found'
  path: string
  message: string
}

/** A change the rules refuse, with every problem found; nothing was changed. */
export class MonitorError extends Error {
  readonly problems: readonly MonitorProblem[]
  constructor(problems: string | readonly MonitorProblem[]) {
    const list =
      typeof problems === 'string'
        ? [{ code: 'access' as const, path: '', message: problems }]
        : problems
    super(
      list
        .map(({ path, message }) => (path ? `${path}: ${message}` : message))
        .join('\n'),
    )
    this.problems = list
  }
}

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
} as const

const SIGNAL_NAME = /^[a-z][a-z0-9_]{0,31}$/

export type NewMonitor = Omit<
  Monitor,
  'id' | 'familiar' | 'created' | 'context' | 'actions' | 'tags'
> & {
  context?: string[]
  actions?: MonitorAction[]
  tags?: Tag[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown, length: number) =>
  typeof value === 'string' && !!value.trim() && value.length <= length

function refProblems(name: string, ref: unknown): MonitorProblem[] {
  const at = `signals.${name}`
  if (!isObject(ref) || typeof ref.path !== 'string') {
    return [
      {
        code: 'shape',
        path: `${at}.path`,
        message: "Give a path ('' for the whole value).",
      },
    ]
  }
  const problems: MonitorProblem[] = []
  if (ref.path.length > MONITOR_LIMITS.path) {
    problems.push({
      code: 'limit',
      path: `${at}.path`,
      message: `Keep a path to ${MONITOR_LIMITS.path} characters.`,
    })
  }
  // A list's order changes as things are added, so a position can come to
  // mean another thing without anyone noticing.
  if (ref.path.split('.').some((part) => /^\d+$/.test(part))) {
    problems.push({
      code: 'list_index',
      path: `${at}.path`,
      message:
        'It picks a place in a list, which can come to mean something else. Read the one thing directly instead, such as with a tool that takes its ID.',
    })
  }
  const kinds = ['source', 'tool', 'resource'].filter((key) => key in ref)
  const webhook = kinds[0] === 'source' && typeof ref.source === 'string'
  const polled =
    kinds[0] === 'tool' && typeof ref.tool === 'string' && isObject(ref.args)
  const subscribed =
    kinds[0] === 'resource' &&
    typeof ref.resource === 'string' &&
    typeof ref.connection === 'string'
  if (kinds.length !== 1 || !(webhook || polled || subscribed)) {
    problems.push({
      code: 'shape',
      path: at,
      message:
        'A signal is { source, path }, { tool, args, path } or { connection, resource, path }.',
    })
  }
  return problems
}

/**
 * Every way `monitor` can't be written as it is, from its own fields;
 * none if it can. What depends on the workspace is checked in `addMonitor`.
 */
export function monitorProblems(monitor: NewMonitor): MonitorProblem[] {
  const { signals, when, resolved, notice, people } = monitor
  const problems: MonitorProblem[] = []
  const add = (code: MonitorProblem['code'], path: string, message: string) =>
    problems.push({ code, path, message })

  const names = isObject(signals) ? Object.keys(signals) : []
  if (!isObject(signals)) {
    add('shape', 'signals', 'Give the signals it reads, by name.')
  } else if (names.length === 0 || names.length > MONITOR_LIMITS.signals) {
    add('limit', 'signals', `Give between 1 and ${MONITOR_LIMITS.signals}.`)
  }
  for (const name of names) {
    if (!SIGNAL_NAME.test(name)) {
      add(
        'name',
        `signals.${name}`,
        'Name signals in lower case, such as tank_level.',
      )
    } else {
      problems.push(...refProblems(name, signals[name]))
    }
  }
  const known = new Set(names)
  problems.push(...conditionProblems(when, known, 'when'))
  if (resolved !== undefined) {
    problems.push(...conditionProblems(resolved, known, 'resolved'))
  }
  const conditionsValid = !problems.some(
    ({ path }) => path.startsWith('when') || path.startsWith('resolved'),
  )
  if (monitor.for !== undefined) {
    if (
      !Number.isSafeInteger(monitor.for) ||
      monitor.for < 0 ||
      monitor.for > MONITOR_LIMITS.for
    ) {
      add('limit', 'for', 'A whole number of ms, at most a week.')
    } else if (monitor.for > 0 && conditionsValid && usesChanged(when)) {
      add(
        'conflict',
        'for',
        "changed holds only at the moment of a change, so it can't hold for a while: drop for.",
      )
    }
  }
  const context = monitor.context ?? []
  if (!Array.isArray(context)) {
    add('shape', 'context', 'List names from signals.')
  } else {
    // Context is only read to judge a notice, never to fire or resolve one.
    const conditions = new Set(
      conditionsValid
        ? [
            ...signalsIn(when),
            ...(resolved === undefined ? [] : signalsIn(resolved)),
          ]
        : [],
    )
    context.forEach((name, index) => {
      if (!known.has(name)) {
        add(
          'unknown_signal',
          `context[${index}]`,
          `${String(name)} is not one of this monitor's signals.`,
        )
      } else if (conditions.has(name)) {
        add(
          'conflict',
          `context[${index}]`,
          `${name} is in when or resolved, so it can't be context too: context is only read to judge the notice.`,
        )
      }
    })
  }
  if (!isObject(notice)) {
    add('shape', 'notice', 'A notice is { title, text }.')
  } else {
    if (!text(notice.title, MONITOR_LIMITS.title)) {
      add(
        'shape',
        'notice.title',
        `Give a title of at most ${MONITOR_LIMITS.title} characters.`,
      )
    }
    if (!text(notice.text, MONITOR_LIMITS.text)) {
      add(
        'shape',
        'notice.text',
        `Give text of at most ${MONITOR_LIMITS.text} characters.`,
      )
    }
  }
  const actions = monitor.actions ?? []
  if (!Array.isArray(actions) || actions.length > MONITOR_LIMITS.actions) {
    add('limit', 'actions', `Give at most ${MONITOR_LIMITS.actions} actions.`)
  } else {
    actions.forEach((action, index) => {
      if (
        !isObject(action) ||
        !text(action.label, MONITOR_LIMITS.label) ||
        (action.done !== undefined &&
          !text(action.done, MONITOR_LIMITS.label)) ||
        typeof action.tool !== 'string' ||
        !isObject(action.args)
      ) {
        add(
          'shape',
          `actions[${index}]`,
          `An action is { label, done?, tool, args }, labels of at most ${MONITOR_LIMITS.label} characters.`,
        )
      }
    })
  }
  const { picture } = monitor
  if (
    picture !== undefined &&
    (!isObject(picture) ||
      typeof picture.tool !== 'string' ||
      !isObject(picture.args))
  ) {
    add(
      'shape',
      'picture',
      'A picture is { tool, args }: a read-only tool that returns an image.',
    )
  }
  if (!PROACTIVITY.includes(monitor.proactivity)) {
    add('shape', 'proactivity', `One of ${PROACTIVITY.join(', ')}.`)
  }
  const { ends } = monitor
  if (
    ends !== undefined &&
    ends !== 'first' &&
    !(Number.isSafeInteger(ends) && ends > 0)
  ) {
    add('shape', 'ends', "'first', or a time in ms since the epoch.")
  }
  const tags = monitor.tags ?? []
  if (!Array.isArray(tags) || tags.some((tag) => !TAGS.includes(tag))) {
    add('shape', 'tags', `Tags come from ${TAGS.join(', ')}.`)
  }
  if (
    !Array.isArray(people) ||
    people.length === 0 ||
    people.length > MONITOR_LIMITS.people ||
    people.some((person) => typeof person !== 'string' || !person)
  ) {
    add('shape', 'people', 'Name the people it is for, by ID.')
  }
  return problems
}

/** The most keys a path problem names, each cut to `KEY_LENGTH`, in `HINT_LENGTH` characters. */
const KEYS_SHOWN = 12
const KEY_LENGTH = 40
const HINT_LENGTH = 300

/**
 * Why `path` picks nothing in `value`, naming what is there at the deepest
 * level it reaches; undefined if it picks something.
 */
export function pathProblem(value: JsonValue, path: string) {
  if (pick(value, path) !== undefined) {
    return undefined
  }
  const parts = path.split('.')
  let reached = 0
  let found: JsonValue = value
  while (isObject(found) && Object.hasOwn(found, parts[reached]!)) {
    found = found[parts[reached++]!] as JsonValue
  }
  const where =
    reached === 0 ? 'the value' : `\`${parts.slice(0, reached).join('.')}\``
  return `\`${parts.slice(0, reached + 1).join('.')}\` not found; ${where} ${whatIs(found)}.`
}

/** What a value is, for saying where a path stopped. */
function whatIs(value: JsonValue) {
  if (Array.isArray(value)) {
    return 'is a list: read one thing by its ID instead'
  }
  if (!isObject(value)) {
    return `is ${value === null ? 'null' : typeof value === 'string' ? 'text' : `a ${typeof value}`}`
  }
  const keys = Object.keys(value)
  if (keys.length === 0) {
    return 'is an empty object'
  }
  const shown: string[] = []
  let length = 0
  for (const key of keys.slice(0, KEYS_SHOWN)) {
    const json = JSON.stringify(
      key.length > KEY_LENGTH ? `${key.slice(0, KEY_LENGTH)}…` : key,
    )
    if (length + json.length > HINT_LENGTH) {
      break
    }
    shown.push(json)
    length += json.length + 2
  }
  const more = keys.length - shown.length
  return `has ${shown.join(', ')}${more ? ` and ${more} more` : ''}`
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

/** What `addMonitor` learns outside its commit, from reads it can't make in one. */
/**
 * How a monitor came to be made:
 * - `step`: by a set-up step, never asked for. It may not watch what this
 *   Familiar already watches for its people, may have no actions, and may
 *   poll only a `local` connection's tools.
 * - `chat`: by the Familiar in chat, not asked for just now; a stop of the
 *   same signal refuses it.
 * - `asked`: a person asked for it just now (in chat or through a host),
 *   so a stop of the same signal gives way.
 */
export type MadeBy = 'step' | 'chat' | 'asked'

export type MonitorChecks = {
  /** Whether `familiar` uses an MCP connection, as of the commit. */
  uses: Uses
  /**
   * A signal source's whole value now; undefined while unknown, which
   * never refuses a monitor. Read only for sources it may read.
   */
  read: (ref: SignalRef) => JsonValue | undefined
  /** Problems found before the commit, such as an action that fits no tool. */
  found?: readonly MonitorProblem[]
  /** Who made it; `chat` by default. */
  by?: MadeBy
  /**
   * Its ID, fixed by the caller so a retry or a second call makes it
   * once: refused if a monitor had it already. A new one by default.
   */
  id?: string
  /** Whether a connection runs on this machine or its network, as of the commit `tx`. */
  local?: (tx: Tx, connection: string) => Promise<boolean>
}

/**
 * Adds a monitor for `familiar`, or throws a MonitorError with every
 * problem: first its own fields (`monitorProblems`); then, with any
 * `found`, its room, its webhook sources, the connections its tools come
 * from, the paths that pick nothing in a source with a value, and the
 * one-Familiar-per-signal-per-person rule, all checked in the same commit,
 * which pi-durable runs alone, so two Familiars can't claim a signal at
 * once and no source or connection is lost between the check and the
 * write. Every fact about its tools is settled here.
 */
export async function addMonitor(
  tx: Tx,
  familiar: FamiliarId,
  monitor: NewMonitor,
  now: number,
  {
    uses,
    read,
    found = [],
    by = 'chat',
    id = crypto.randomUUID(),
    local = async () => false,
  }: MonitorChecks,
): Promise<Monitor> {
  const automatic = by === 'step'
  const own = monitorProblems(monitor)
  if (own.length) {
    throw new MonitorError(own)
  }
  if (typeof monitor.ends === 'number' && monitor.ends <= now) {
    throw new MonitorError([
      { code: 'shape', path: 'ends', message: 'An end in the future.' },
    ])
  }
  if (automatic && monitor.actions?.length) {
    throw new MonitorError([
      {
        code: 'access',
        path: 'actions',
        message:
          'A monitor nobody asked for has no buttons: leave actions out.',
      },
    ])
  }
  // One problem per field: the first found says it.
  const problems = [...found]
  const add = (problem: MonitorProblem) => {
    if (!problems.some(({ path }) => path === problem.path)) {
      problems.push(problem)
    }
  }
  const record = (await tx.doc(Rooms)).rooms[monitor.room]
  if (!record || !membersOf(record).includes(familiar)) {
    add({
      code: 'access',
      path: 'room',
      message: 'Its room must be one the Familiar is in.',
    })
  }
  const sources = await tx.doc(Sources)
  // The reverse of what `removeReaders` checks, so what it would remove
  // can't be added.
  const readable = async (ref: SignalRef | { tool: string }, at: string) => {
    if ('source' in ref) {
      if (granted(sources, ref.source, familiar)) {
        return true
      }
      add({
        code: 'access',
        path: `${at}.source`,
        message: `No source ${ref.source} this Familiar can read.`,
      })
      return false
    }
    const connection =
      'tool' in ref ? mcpServerOfTool(ref.tool) : ref.connection
    if (connection && (await uses(tx, familiar, connection))) {
      return true
    }
    add({
      code: 'access',
      path: `${at}.${'tool' in ref ? 'tool' : 'resource'}`,
      message: `${'tool' in ref ? ref.tool : ref.resource} isn't from a connection this Familiar uses.`,
    })
    return false
  }
  // Only what the Familiar can read goes further, so a refusal never tells
  // of a source it can't read, nor of another Familiar's monitor on one.
  const readableNames = new Set<string>()
  for (const [name, ref] of Object.entries(monitor.signals)) {
    const at = `signals.${name}`
    if (
      found.some(({ path }) => path.startsWith(`${at}.`)) ||
      !(await readable(ref, at))
    ) {
      continue
    }
    readableNames.add(name)
    if (automatic && 'tool' in ref) {
      const connection = mcpServerOfTool(ref.tool)
      if (!connection || !(await local(tx, connection))) {
        add({
          code: 'access',
          path: `${at}.tool`,
          message: `Polling ${connection ?? ref.tool} each minute costs it a call a minute: unasked, only read a server on this network that way, or a resource.`,
        })
        continue
      }
    }
    const value = read(ref)
    const problem =
      value === undefined ? undefined : pathProblem(value, ref.path)
    if (problem) {
      add({ code: 'path_not_found', path: `${at}.path`, message: problem })
      continue
    }
    // A condition tests one value: a whole object or list never equals one.
    const picked = value === undefined ? undefined : pick(value, ref.path)
    if (picked !== null && typeof picked === 'object') {
      add({
        code: 'path_not_found',
        path: `${at}.path`,
        message: `\`${ref.path || '(the whole value)'}\` picks more than one value: it ${whatIs(picked)}. Pick one.`,
      })
    }
  }
  if (monitor.picture) {
    await readable(monitor.picture, 'picture')
  }
  const mine = await familiarDoc(tx, Monitors, familiar)
  if (
    Object.hasOwn(mine.monitors, id) ||
    mine.removed.some((removed) => removed.id === id)
  ) {
    throw new MonitorError('That monitor is made already: change nothing.')
  }
  if (Object.keys(mine.monitors).length >= MONITOR_LIMITS.monitors) {
    add({
      code: 'limit',
      path: '',
      message: `There are already ${MONITOR_LIMITS.monitors} monitors, the most a Familiar keeps. Remove one first.`,
    })
  }

  const added: Monitor = {
    id,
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
    ...(monitor.ends !== undefined && { ends: monitor.ends }),
  }

  // Every clash, each at the `when` signal it's on: what the
  // one-Familiar-per-signal-per-person rule holds.
  const held = new Map(
    [...new Set(signalsIn(added.when))]
      .filter((name) => readableNames.has(name))
      .map((name) => [signalKey(added.signals[name]!), name]),
  )
  // A person's stop holds until they ask again, whoever writes the monitor.
  if (by !== 'asked') {
    const stopped = mine.removed.find(({ signals }) =>
      signals.some((key) => held.has(key)),
    )
    if (stopped) {
      throw new MonitorError(
        automatic
          ? `Watching "${stopped.title}" was stopped, so don't watch it again unasked.`
          : `They stopped "${stopped.title}" before: watch it again only if they ask for it now (asked: true).`,
      )
    }
  }
  // Never asked for: it may not watch what this Familiar already watches.
  if (automatic) {
    const covered = Object.values(mine.monitors).find(
      (monitor) =>
        monitor.people.some((person) => added.people.includes(person)) &&
        heldSignals(monitor).some((key) => held.has(key)),
    )
    if (covered) {
      throw new MonitorError(
        `You already keep an eye on that ("${covered.notice.title}"): change nothing.`,
      )
    }
  }
  const { familiars } = await tx.doc(Familiars)
  for (const [id, other] of Object.entries(familiars)) {
    if (Number(id) === familiar) {
      continue
    }
    const theirs = await familiarDoc(tx, Monitors, Number(id) as FamiliarId)
    for (const clash of Object.values(theirs.monitors)) {
      if (!clash.people.some((person) => added.people.includes(person))) {
        continue
      }
      for (const key of new Set(heldSignals(clash))) {
        const name = held.get(key)
        if (name !== undefined) {
          problems.push({
            code: 'taken',
            path: `signals.${name}`,
            message: `${other.name} already keeps an eye on that for them ("${clash.notice.title}"), so don't add another.`,
          })
        }
      }
    }
  }
  if (problems.length) {
    throw new MonitorError(problems)
  }

  mine.monitors[added.id] = added
  return added
}

/**
 * `state`'s monitor `id`, if it has one: the one lookup by an outside ID,
 * so an ID such as `__proto__` never reaches the prototype.
 */
export const monitorOf = (state: Readonly<MonitorsState>, id: string) =>
  Object.hasOwn(state.monitors, id) ? state.monitors[id] : undefined

/** `state`'s monitor `id`, or a MonitorError if there's none. */
export function existingMonitor(state: MonitorsState, id: string) {
  const monitor = monitorOf(state, id)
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
 * for.
 */
export function seeLess(monitor: Monitor): SeeLess {
  const was = monitor.proactivity
  const now = PROACTIVITY[PROACTIVITY.indexOf(was) - 1]
  if (!now) {
    return { outcome: 'ask' }
  }
  monitor.proactivity = now
  return { outcome: 'quieter', was, now }
}

/** Sets proactivity, such as undoing a step down. */
export function setProactivity(monitor: Monitor, proactivity: Proactivity) {
  if (!PROACTIVITY.includes(proactivity)) {
    throw new MonitorError(`proactivity is one of ${PROACTIVITY.join(', ')}.`)
  }
  monitor.proactivity = proactivity
}

/**
 * Ends a monitor with no record: it ended by itself (`ends`), or lost what
 * it reads. Nothing if it's gone already.
 */
export function endMonitor(state: MonitorsState, id: string) {
  if (monitorOf(state, id)) {
    delete state.monitors[id]
  }
}

/**
 * A person stopped a monitor: removes it, leaving a record so nothing
 * brings it back unasked. Records are kept for good: a stop is never
 * forgotten. Throws a MonitorError if there's none.
 */
export function removeMonitor(state: MonitorsState, id: string, now: number) {
  const monitor = existingMonitor(state, id)
  delete state.monitors[id]
  state.removed = [
    ...state.removed,
    {
      id,
      title: monitor.notice.title,
      signals: heldSignals(monitor),
      removed: now,
    },
  ]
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
  ].some((ref) =>
    'tool' in ref
      ? ref.tool.startsWith(prefix)
      : 'resource' in ref && ref.connection === reads.connection,
  )
}

/**
 * Ends the monitors of `familiars` that read through `reads`: what losing a
 * webhook source or a connection means, in the commit that loses it. No
 * records: they were lost, not stopped, so they may be made again.
 */
export async function removeReaders(
  tx: Tx,
  reads: Reads,
  familiars: readonly FamiliarId[],
) {
  const registry = (await tx.doc(Familiars)).familiars
  for (const familiar of familiars) {
    if (!registry[familiar]) {
      continue
    }
    const state = await familiarDoc(tx, Monitors, familiar)
    for (const monitor of Object.values(state.monitors)) {
      // Lost, not stopped: no record, so it may be made again.
      if (readsThrough(monitor, reads)) {
        endMonitor(state, monitor.id)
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
