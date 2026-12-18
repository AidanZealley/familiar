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
  conditionProblems,
  evaluate,
  normalised,
  pick,
  signalsIn,
  usesChanged,
  type Condition,
} from './conditions.ts'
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

/** What a removal leaves, so automatic creation never brings back one stopped. */
export type RemovedMonitor = {
  id: string
  title: string
  /** What it watched (see `watchedKeys`). */
  watched: string[]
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
        'It picks a place in a list, which can come to mean something else. Read a value that names the one thing instead.',
    })
  }
  const webhook =
    typeof ref.webhook === 'string' &&
    (ref.subject === undefined || typeof ref.subject === 'string') &&
    !('resource' in ref)
  const subscribed =
    typeof ref.resource === 'string' &&
    typeof ref.connection === 'string' &&
    !('webhook' in ref)
  if (!webhook && !subscribed) {
    problems.push({
      code: 'shape',
      path: at,
      message:
        'A signal is { webhook, subject?, path } or { connection, resource, path }.',
    })
  }
  return problems
}

/**
 * Whether `proactivity` would follow up an event, which is over as it
 * arrives: there is nothing still going on to tell of again.
 */
const followsEvent = (
  { trigger }: Pick<Monitor, 'trigger'>,
  proactivity: Proactivity,
) =>
  isObject(trigger) && trigger.kind === 'event' && proactivity === 'follow-up'
const NO_FOLLOW_UP =
  "An event is over once it's told of, so it can't be followed up: use notify or quiet, or watch a state."

/** Every way `trigger` isn't one over `known` signal names. */
function triggerProblems(
  trigger: unknown,
  known: ReadonlySet<string>,
): MonitorProblem[] {
  if (!isObject(trigger)) {
    return [
      { code: 'shape', path: 'trigger', message: 'Give a state or an event.' },
    ]
  }
  if (trigger.kind === 'event') {
    const { on, match } = trigger as EventTrigger
    const problems: MonitorProblem[] = []
    if (
      !isObject(on) ||
      typeof on.webhook !== 'string' ||
      (on.subject !== undefined && typeof on.subject !== 'string')
    ) {
      problems.push({
        code: 'shape',
        path: 'trigger.on',
        message:
          'An event is on { webhook, subject? }: only webhooks send them.',
      })
    }
    if (match !== undefined) {
      const wrong = conditionProblems(match, known, 'trigger.match')
      problems.push(...wrong)
      if (!wrong.length && usesChanged(match)) {
        problems.push({
          code: 'conflict',
          path: 'trigger.match',
          message:
            'An event is a message on its own, so nothing in it has changed: test its values, or watch a state.',
        })
      }
    }
    return problems
  }
  if (trigger.kind !== 'state') {
    return [
      {
        code: 'shape',
        path: 'trigger.kind',
        message: 'kind is state or event.',
      },
    ]
  }
  const { when, for: lasting, resolved } = trigger as StateTrigger
  const problems = conditionProblems(when, known, 'trigger.when')
  if (
    lasting !== undefined &&
    (!Number.isSafeInteger(lasting) ||
      lasting < 0 ||
      lasting > MONITOR_LIMITS.for)
  ) {
    problems.push({
      code: 'limit',
      path: 'trigger.for',
      message: 'A whole number of ms, at most a week.',
    })
  } else if (lasting && !problems.length && usesChanged(when)) {
    problems.push({
      code: 'conflict',
      path: 'trigger.for',
      message:
        "changed holds only at the moment of a change, so it can't hold for a while: drop for.",
    })
  }
  if (resolved !== undefined) {
    problems.push(...conditionProblems(resolved, known, 'trigger.resolved'))
  }
  return problems
}

/** The signal names `trigger` reads to fire or resolve. */
const triggerSignals = (trigger: Trigger) =>
  (trigger.kind === 'state'
    ? [trigger.when, trigger.resolved]
    : [trigger.match]
  ).flatMap((condition) => (condition ? signalsIn(condition) : []))

/**
 * Every way `monitor` can't be written as it is, from its own fields;
 * none if it can. What depends on the workspace is checked in `addMonitor`.
 */
export function monitorProblems(monitor: NewMonitor): MonitorProblem[] {
  const { signals, trigger, notice, people } = monitor
  const problems: MonitorProblem[] = []
  const add = (code: MonitorProblem['code'], path: string, message: string) =>
    problems.push({ code, path, message })

  const names = isObject(signals) ? Object.keys(signals) : []
  if (!isObject(signals)) {
    add('shape', 'signals', 'Give the signals it reads, by name.')
  } else if (names.length > MONITOR_LIMITS.signals) {
    add('limit', 'signals', `Give at most ${MONITOR_LIMITS.signals}.`)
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
  const unfit = triggerProblems(trigger, known)
  problems.push(...unfit)
  const context = monitor.context ?? []
  if (!Array.isArray(context)) {
    add('shape', 'context', 'List names from signals.')
  } else {
    // Context is only read to judge a notice, never to fire or resolve one.
    const conditions = new Set(unfit.length ? [] : triggerSignals(trigger))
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
          `${name} is in the trigger, so it can't be context too: context is only read to judge the notice.`,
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
  } else if (followsEvent(monitor, monitor.proactivity)) {
    add('conflict', 'proactivity', NO_FOLLOW_UP)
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
    const json = JSON.stringify(
      name.length > KEY_LENGTH ? `${name.slice(0, KEY_LENGTH)}…` : name,
    )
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

/**
 * What `monitor` watches for its people, as keys, each with the field that
 * says so: by these, two monitors are the same. A state's are the signals
 * in `when`. An event's is its webhook, subject and `match` together, as
 * "blog down" and "NAS down" read the same signal. Losing a webhook removes
 * the monitors that read it, which frees them for another Familiar.
 */
export function watchedKeys({ trigger, signals }: Monitor) {
  if (trigger.kind === 'state') {
    return new Map(
      signalsIn(trigger.when).map((name) => [
        signalKey(signals[name]!),
        `signals.${name}`,
      ]),
    )
  }
  const match =
    trigger.match &&
    canonical(
      normalised(trigger.match, (name) => {
        const ref = signals[name]!
        return readsMessage(trigger, ref) ? ref.path : signalKey(ref)
      }),
    )
  return new Map([
    [`event ${sourceKey(trigger.on)} ${match ?? 'any'}`, 'trigger'],
  ])
}

/** Whether `familiar` uses the MCP connection `connection` as of `tx`. */
export type Uses = (
  tx: Tx,
  familiar: FamiliarId,
  connection: string,
) => Promise<boolean>

/**
 * How a monitor came to be made:
 * - `step`: by a set-up step, never asked for. It may not watch what this
 *   Familiar already watches for its people, and may have no actions.
 * - `chat`: by the Familiar in chat, not asked for just now; a stop of the
 *   same thing refuses it.
 * - `asked`: a person asked for it just now (in chat or through a host),
 *   so a stop of the same thing gives way.
 */
export type MadeBy = 'step' | 'chat' | 'asked'

/** What `addMonitor` learns outside its commit, from reads it can't make in one. */
export type MonitorChecks = {
  /** Whether `familiar` uses an MCP connection, as of the commit. */
  uses: Uses
  /**
   * A resource's whole value now, by its signal; undefined while unknown,
   * which never refuses a monitor. Read only for those it may read.
   */
  resource: (ref: SignalRef) => JsonValue | undefined
  /** Problems found before the commit, such as an action that fits no tool. */
  found?: readonly MonitorProblem[]
  /** Who made it; `chat` by default. */
  by?: MadeBy
  /**
   * Its ID, fixed by the caller so a retry or a second call makes it
   * once: refused if a monitor had it already. A new one by default.
   */
  id?: string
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

/**
 * Adds a monitor for `familiar`, or throws a MonitorError with every
 * problem: first its own fields (`monitorProblems`); then, with any
 * `found`, its room, its webhooks, the connections its tools come from, the
 * paths that pick nothing in a known value, and the
 * one-Familiar-per-thing-per-person rule, all checked in the same commit,
 * which pi-durable runs alone, so two Familiars can't claim a thing at
 * once and no webhook or connection is lost between the check and the
 * write. Every fact about its tools is settled here.
 */
export async function addMonitor(
  tx: Tx,
  familiar: FamiliarId,
  monitor: NewMonitor,
  now: number,
  {
    uses,
    resource,
    found = [],
    by = 'chat',
    id = crypto.randomUUID(),
  }: MonitorChecks,
): Promise<AddedMonitor> {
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
    const problem = pathProblem(value, ref.path)
    if (problem) {
      wrong(`${at}.path`, problem)
      continue
    }
    // A condition tests one value: a whole object or list never equals one.
    // A copy: what a commit reads is only readable inside it.
    const one = JSON.parse(JSON.stringify(pick(value, ref.path))) as JsonValue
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
    trigger,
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

  // A thing it can't read is a problem already, and says nothing of others.
  const held = problems.some(({ code }) => code === 'access')
    ? new Map<string, string>()
    : watchedKeys(added)
  // A person's stop holds until they ask again, whoever writes the monitor.
  if (by !== 'asked') {
    const stopped = mine.removed.find(({ watched }) =>
      watched.some((key) => held.has(key)),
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
        [...watchedKeys(monitor).keys()].some((key) => held.has(key)),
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
      for (const key of watchedKeys(clash).keys()) {
        const path = held.get(key)
        if (path !== undefined) {
          problems.push({
            code: 'taken',
            path,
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

/** Sets proactivity, such as undoing a step down. */
export function setProactivity(monitor: Monitor, proactivity: Proactivity) {
  if (!PROACTIVITY.includes(proactivity)) {
    throw new MonitorError(`proactivity is one of ${PROACTIVITY.join(', ')}.`)
  }
  if (followsEvent(monitor, proactivity)) {
    throw new MonitorError(NO_FOLLOW_UP)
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
      watched: [...watchedKeys(monitor).keys()],
      removed: now,
    },
  ]
}

/** What a monitor can lose access to: a webhook, or a connection. */
export type Reads = { webhook: string } | { connection: string }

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
        (ref) => 'resource' in ref && ref.connection === reads.connection,
      ) ||
      (!!picture && mcpServerOfTool(picture.tool) === reads.connection)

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
