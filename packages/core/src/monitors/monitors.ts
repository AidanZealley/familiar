import type { JsonValue } from '@earendil-works/chord/json'
import {
  defineDocFamily,
  type JsonObject,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import { mcpServerOfTool } from '../mcp/connection.ts'
import { membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import {
  familiarDoc,
  Familiars,
  type FamiliarId,
} from '../workspace/familiars.ts'
import {
  canonical,
  evaluate,
  isObject,
  normalised,
  pick,
  type Condition,
} from './conditions.ts'
import { clip } from './lines.ts'
import {
  newestOf,
  signalKey,
  sourceKey,
  usesWebhook,
  WebhookValues,
  Webhooks,
  type LatestValue,
  type SignalRef,
  type Source,
} from './webhooks.ts'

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
 * What fires a monitor: a `state` becoming true, once until it stops
 * ("if the door stays open"), or an `event`, on every message that matches
 * ("when a build fails"). The kind is the monitor's, never the webhook's.
 */
export type Trigger =
  | {
      kind: 'state'
      /** Fires when this holds, for `for` ms if given. */
      when: Condition
      /** How long `when` must hold before it fires, in ms; absorbs flapping. */
      for?: number
      /** Resolves the occurrence when this holds; default, when `when` doesn't. */
      resolved?: Condition
    }
  | {
      kind: 'event'
      /** The messages it hears: about `subject`, or all of them without. */
      on: { webhook: string; subject?: string }
      /** Fires on those that match; on every one without. */
      match?: Condition
    }

export type StateTrigger = Extract<Trigger, { kind: 'state' }>
export type EventTrigger = Extract<Trigger, { kind: 'event' }>

/**
 * What a Familiar keeps an eye on for people: a trigger over signals,
 * and what to tell them when it fires. Addressed by its globally unique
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
  /**
   * The values it reads, by names its conditions use: each a latest value,
   * or an event's own message (see `readsMessage`).
   */
  signals: Record<string, SignalRef>
  trigger: Trigger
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

/** An inactive monitor has no current state. */
export type MonitorView = Monitor & { state?: MonitorState }

/** What a removal leaves, so automatic creation never brings back one stopped. */
export type RemovedMonitor = {
  id: string
  title: string
  /** What it watched (see `watchKey`). */
  watched: string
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
 * as a path such as `signals.tank.path`, `trigger.when.all[0]` or `actions[1].args`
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

export type NewMonitor = Omit<
  Monitor,
  'id' | 'familiar' | 'created' | 'context' | 'actions' | 'tags'
> & {
  context?: string[]
  actions?: MonitorAction[]
  tags?: Tag[]
}

/** The most keys a path problem names, each cut to `KEY_LENGTH`, in `HINT_LENGTH` characters. */
const KEYS_SHOWN = 12
const KEY_LENGTH = 40
const HINT_LENGTH = 300

/** What a value is, for saying where a path stopped. */
function whatIs(value: JsonValue) {
  if (Array.isArray(value)) {
    return 'is a list: read a value that names the one thing instead'
  }
  if (!isObject(value)) {
    return `is ${value === null ? 'null' : typeof value === 'string' ? 'text' : `a ${typeof value}`}`
  }
  const keys = Object.keys(value)
  return keys.length === 0 ? 'is an empty object' : `has ${someOf(keys)}`
}

/** As many of `names` as a problem shows, and how many more there are. */
function someOf(names: readonly string[]) {
  const shown: string[] = []
  let length = 0
  for (const name of names.slice(0, KEYS_SHOWN)) {
    const json = JSON.stringify(clip(name, KEY_LENGTH))
    if (length + json.length > HINT_LENGTH) {
      break
    }
    shown.push(json)
    length += json.length + 2
  }
  const more = names.length - shown.length
  return `${shown.join(', ')}${more ? ` and ${more} more` : ''}`
}

/**
 * Whether `ref` reads the message that fired `trigger` rather than a latest
 * value: an event's own webhook, unless it names another subject (such as
 * who is home, on a webhook that tells of many things).
 */
export const readsMessage = (trigger: Trigger, ref: SignalRef) =>
  trigger.kind === 'event' &&
  'webhook' in ref &&
  ref.webhook === trigger.on.webhook &&
  (ref.subject === undefined || ref.subject === trigger.on.subject)

/** Compare firing rules by source and path, independent of local signal names. */
function watchKey({ trigger, signals }: Monitor) {
  const condition = (test: Condition) =>
    canonical(
      normalised(test, (name) => {
        const ref = signals[name]!
        return readsMessage(trigger, ref) ? ref.path : signalKey(ref)
      }),
    )
  return trigger.kind === 'state'
    ? `state ${trigger.for ?? 0} ${condition(trigger.when)}`
    : `event ${sourceKey(trigger.on)} ${trigger.match ? condition(trigger.match) : 'any'}`
}

/** Whether `familiar` uses the MCP connection `connection` as of `tx`. */
export type Uses = (
  tx: Tx,
  familiar: FamiliarId,
  connection: string,
  kind: 'resource' | 'tool',
) => Promise<boolean>

/**
 * How a monitor came to be made:
 * - Background setup supplies a stable ID and topic for retries. It skips
 *   conditions this Familiar already watches for the same people.
 * - `chat`: by the Familiar in chat, not asked for just now; a stop of the
 *   same thing refuses it.
 * - `asked`: a person asked for it just now (in chat or through a host),
 *   so a stop of the same thing gives way.
 */
export type MadeBy = { id: string; about: string } | 'chat' | 'asked'

/** What `addMonitor` learns outside its commit, from reads it can't make in one. */
type MonitorChecks = {
  /** Whether `familiar` uses an MCP connection, as of the commit. */
  uses: Uses
  /**
   * A resource's whole value now, by its signal; undefined while unknown,
   * which never refuses a monitor. Read only for those it may read.
   */
  resource: (ref: SignalRef) => JsonValue | undefined
  /** Problems found before the commit, such as an action that fits no tool. */
  found: readonly MonitorProblem[]
  by: MadeBy
}

/**
 * A monitor just added, against current values, so one that reads the
 * wrong thing shows when it's written.
 */
export type AddedMonitor = {
  monitor: Monitor
  /** Each signal's value now; null for a null or unknown one. */
  values: Record<string, JsonValue>
  /**
   * Whether a state holds now, or the last message would have fired an
   * event; null while that's unknown.
   */
  holds: boolean | null
  /**
   * What looks wrong with an event but may not be, as the next message may
   * be another kind than the last.
   */
  warnings: string[]
}

async function readSignals(
  tx: Tx,
  familiar: FamiliarId,
  monitor: NewMonitor,
  { uses, resource, found }: MonitorChecks,
  add: (problem: MonitorProblem) => void,
) {
  const webhooks = await tx.doc(Webhooks)
  // The reverse of what `removeReaders` checks, so what it would remove
  // can't be added.
  const readable = async (ref: Source | { tool: string }, at: string) => {
    if ('webhook' in ref) {
      if (usesWebhook(webhooks, ref.webhook, familiar)) {
        return true
      }
      add({
        code: 'access',
        path: `${at}.webhook`,
        message: `No webhook ${ref.webhook} this Familiar can read.`,
      })
      return false
    }
    const connection =
      'tool' in ref ? mcpServerOfTool(ref.tool) : ref.connection
    const kind = 'tool' in ref ? 'tool' : 'resource'
    if (connection && (await uses(tx, familiar, connection, kind))) {
      return true
    }
    add({
      code: 'access',
      path: `${at}.${kind}`,
      message:
        'tool' in ref
          ? `${ref.tool} isn't from a connection this Familiar uses.`
          : `${ref.resource} isn't from a connection this Familiar uses with live updates enabled.`,
    })
    return false
  }
  // Only what the Familiar can read goes further, so a refusal never tells
  // of something it can't read, nor of another Familiar's monitor on one.
  const { trigger } = monitor
  const warnings: string[] = []
  const picked = new Map<string, JsonValue>()
  const latestOf = async (webhook: string) =>
    (await tx.doc(WebhookValues, webhook, null)).values
  /** Why nothing is known of `subject`, if others are. */
  const subjectProblem = (
    values: readonly LatestValue[],
    subject: string | undefined,
  ) => {
    const subjects = values.map((value) => value.subject)
    return !subjects.length || subjects.includes(subject)
      ? undefined
      : `No message ${subject === undefined ? 'without a subject' : `about ${JSON.stringify(subject)}`} yet; it has told of ${someOf(subjects.map((known) => known ?? '(no subject)'))}.`
  }
  let last: LatestValue | undefined
  if (trigger.kind === 'event' && (await readable(trigger.on, 'trigger.on'))) {
    const { webhook, subject } = trigger.on
    const values = await latestOf(webhook)
    last = newestOf(values, subject)
    const problem =
      subject === undefined ? undefined : subjectProblem(values, subject)
    if (problem) {
      warnings.push(`trigger.on.subject: ${problem}`)
    }
  }
  for (const [name, ref] of Object.entries(monitor.signals)) {
    const at = `signals.${name}`
    if (
      found.some(({ path }) => path.startsWith(`${at}.`)) ||
      !(await readable(ref, at))
    ) {
      continue
    }
    const message = readsMessage(trigger, ref)
    // The last message may be of another kind than the one it waits for.
    const wrong = (path: string, text: string) =>
      message
        ? warnings.push(`${path}: ${text}`)
        : add({ code: 'path_not_found', path, message: text })
    let value: JsonValue | undefined
    if (message) {
      value = last?.value
    } else if ('webhook' in ref) {
      const values = await latestOf(ref.webhook)
      const problem = subjectProblem(values, ref.subject)
      if (problem) {
        wrong(`${at}.subject`, problem)
      }
      value = values.find(({ subject }) => subject === ref.subject)?.value
    } else {
      value = resource(ref)
    }
    if (value === undefined) {
      continue
    }
    const selected = pick(value, ref.path, (parent, parts, index) => {
      const where = index
        ? `\`${parts.slice(0, index).join('.')}\``
        : 'the value'
      wrong(
        `${at}.path`,
        `\`${parts.slice(0, index + 1).join('.')}\` not found; ${where} ${whatIs(parent)}.`,
      )
    })
    if (selected === undefined) {
      continue
    }
    // Values read from a transaction can't escape it.
    const one = JSON.parse(JSON.stringify(selected)) as JsonValue
    if (one !== null && typeof one === 'object') {
      wrong(
        `${at}.path`,
        `\`${ref.path || '(the whole value)'}\` picks more than one value: it ${whatIs(one)}. Pick one.`,
      )
    }
    picked.set(name, one)
  }
  if (monitor.picture) {
    await readable(monitor.picture, 'picture')
  }
  return { picked, last, warnings }
}

function prepareMonitor(
  monitor: NewMonitor,
  familiar: FamiliarId,
  id: string,
  now: number,
): Monitor {
  return {
    id,
    familiar,
    room: monitor.room,
    people: [...new Set(monitor.people)],
    ...(monitor.creator && { creator: monitor.creator }),
    signals: monitor.signals,
    trigger: monitor.trigger,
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
}

async function conflicts(
  tx: Tx,
  mine: MonitorsState,
  added: Monitor,
  by: MadeBy,
) {
  const key = watchKey(added)
  const overlaps = (other: Monitor) =>
    other.people.some((person) => added.people.includes(person)) &&
    watchKey(other) === key
  if (by !== 'asked') {
    const stopped = mine.removed.find(({ watched }) => watched === key)
    if (stopped) {
      throw new MonitorError(
        typeof by === 'object'
          ? `Watching "${stopped.title}" was stopped, so don't watch it again unasked.`
          : `They stopped "${stopped.title}" before: watch it again only if they ask for it now (asked: true).`,
      )
    }
  }
  if (typeof by === 'object') {
    const covered = Object.values(mine.monitors).find(overlaps)
    if (covered) {
      throw new MonitorError(
        `You already keep an eye on that ("${covered.notice.title}"): change nothing.`,
      )
    }
  }
  const problems: MonitorProblem[] = []
  const { familiars } = await tx.doc(Familiars)
  for (const [id, other] of Object.entries(familiars)) {
    if (Number(id) === added.familiar) {
      continue
    }
    const theirs = await familiarDoc(tx, Monitors, Number(id) as FamiliarId)
    const clash = Object.values(theirs.monitors).find(overlaps)
    if (clash) {
      problems.push({
        code: 'taken',
        path: 'trigger',
        message: `${other.name} already keeps an eye on that for them ("${clash.notice.title}"), so don't add another.`,
      })
    }
  }
  return problems
}

/** The caller validates fields before external reads. Check access and competing
 * monitors in the same transaction as the write so two Familiars can't race. */
export async function addMonitor(
  tx: Tx,
  familiar: FamiliarId,
  monitor: NewMonitor,
  now: number,
  checks: MonitorChecks,
): Promise<AddedMonitor> {
  const { by, found } = checks
  const id = typeof by === 'object' ? by.id : crypto.randomUUID()
  const { trigger } = monitor
  if (typeof monitor.ends === 'number' && monitor.ends <= now) {
    throw new MonitorError([
      { code: 'shape', path: 'ends', message: 'An end in the future.' },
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
  const { picked, last, warnings } = await readSignals(
    tx,
    familiar,
    monitor,
    checks,
    add,
  )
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

  const added = prepareMonitor(monitor, familiar, id, now)
  // Don't disclose another Familiar's monitors through an inaccessible source.
  if (!problems.some(({ code }) => code === 'access')) {
    problems.push(...(await conflicts(tx, mine, added, by)))
  }
  if (problems.length) {
    throw new MonitorError(problems)
  }

  mine.monitors[added.id] = added
  const valueOf = (name: string) => picked.get(name)
  const condition = trigger.kind === 'state' ? trigger.when : trigger.match
  return {
    monitor: added,
    values: Object.fromEntries(
      Object.keys(added.signals).map((name) => [name, valueOf(name) ?? null]),
    ),
    holds:
      trigger.kind === 'event' && !last
        ? null
        : condition
          ? (evaluate(condition, valueOf, new Set()) ?? null)
          : true,
    warnings,
  }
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

/** An event is over when it arrives, so there is nothing to follow up. */
export function followUpProblem(
  { trigger }: Pick<Monitor, 'trigger'>,
  proactivity: Proactivity,
) {
  if (
    isObject(trigger) &&
    trigger.kind === 'event' &&
    proactivity === 'follow-up'
  ) {
    return "An event is over once it's told of, so it can't be followed up: use notify or quiet, or watch a state."
  }
}

/** Sets proactivity, such as undoing a step down. */
export function setProactivity(monitor: Monitor, proactivity: Proactivity) {
  if (!PROACTIVITY.includes(proactivity)) {
    throw new MonitorError(`proactivity is one of ${PROACTIVITY.join(', ')}.`)
  }
  const problem = followUpProblem(monitor, proactivity)
  if (problem) {
    throw new MonitorError(problem)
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
 * forgotten. A replayed stop can safely find it gone.
 */
export function removeMonitor(
  state: MonitorsState,
  id: string,
  missing: 'ignore' | 'error',
) {
  const monitor =
    missing === 'ignore' ? monitorOf(state, id) : existingMonitor(state, id)
  if (!monitor) {
    return
  }
  delete state.monitors[id]
  state.removed = [
    ...state.removed,
    {
      id,
      title: monitor.notice.title,
      watched: watchKey(monitor),
    },
  ]
}

/** What a monitor can lose access to: a webhook, or a connection. */
export type Reads =
  { webhook: string } | { connection: string } | { updates: string }

/** Whether `monitor` reads through `reads`: its event, a signal, or its picture. */
export const readsThrough = (
  { signals, trigger, picture }: Monitor,
  reads: Reads,
) =>
  'webhook' in reads
    ? (trigger.kind === 'event' && trigger.on.webhook === reads.webhook) ||
      Object.values(signals).some(
        (ref) => 'webhook' in ref && ref.webhook === reads.webhook,
      )
    : Object.values(signals).some(
        (ref) =>
          'resource' in ref &&
          ref.connection ===
            ('updates' in reads ? reads.updates : reads.connection),
      ) ||
      ('connection' in reads &&
        !!picture &&
        mcpServerOfTool(picture.tool) === reads.connection)

/**
 * Ends the monitors of `familiars` that read through `reads`: what losing a
 * webhook or a connection means, in the commit that loses it. No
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

/** One firing of a monitor: a state's from fire to resolve, or an event's. */
export type Occurrence = {
  id: string
  firedAt: number
  /**
   * What an event's message was about, if it said and its monitor hears
   * every subject: what tells one firing from another.
   */
  subject?: string
  /** Every signal's value when it fired; null where unknown. */
  values: Record<string, JsonValue>
}

/**
 * A notice an event may still add to: the same message again (`key`) less
 * than a minute after its `last` is told of as a count on that notice, by
 * the `task` that delivers it.
 */
export type Run = {
  task: TaskId<null>
  key: string
  count: number
  last: number
}

/**
 * Where a monitor is between evaluations; absent is inactive. A state is
 * `pending` or `firing`; an event is `repeating` while any run is open.
 */
export type MonitorState =
  | { status: 'pending'; since: number }
  | { status: 'firing'; occurrence: Occurrence }
  | { status: 'repeating'; runs: Run[] }
