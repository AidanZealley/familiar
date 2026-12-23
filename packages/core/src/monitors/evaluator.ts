import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineDoc,
  type Harness,
  type SetTimer,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import type { McpResources, ResourceRef } from '../mcp/manager.ts'
import {
  familiarDoc,
  Familiars,
  readFamiliarDoc,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { canonical, evaluate, pick, signalsIn } from './conditions.ts'
import {
  endMonitor,
  Monitors,
  readsMessage,
  type EventTrigger,
  type Monitor,
  type MonitorState,
  type Occurrence,
  type Run,
  type StateTrigger,
} from './monitors.ts'
import {
  sourceKey,
  WEBHOOK_LIMITS,
  webhookOf,
  Webhooks,
  WebhookValues,
  type Received,
  type SignalRef,
  type WebhookMessage,
  type WebhooksState,
} from './webhooks.ts'

/**
 * Where each monitor is, by monitor ID: the transitions the evaluator
 * stored. Written only by the evaluator. Kept across restarts, so `for`
 * windows survive one.
 */
export const MonitorStates = defineDoc<{
  states: Record<string, MonitorState>
  /**
   * Follow-up monitors whose `when` reads a resource with no value now, by ID:
   * when the silence began and whether its no-data notice went out. Kept
   * across restarts, so a long silence isn't timed from each one; dropped
   * once each has a value again, so each silence is told of once.
   */
  silences?: Record<string, Silence>
}>({
  kind: 'familiar.monitors.states',
  version: 1,
  scope: 'session',
  initial: () => ({ states: {} }),
  checkpointWhen: () => true,
})

/**
 * The least silence a no-data notice waits for, whatever a monitor's
 * `for`: long enough for a server to restart and its connection to come
 * back, so neither is news.
 */
export const SILENT_AFTER_MS = 5 * 60_000

/**
 * How long after an event's message the same one again only adds to its
 * notice's count.
 */
export const REPEAT_WITHIN_MS = 60_000

/** The longest delay setTimeout keeps; a longer wait wakes early and re-arms. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

type StateMonitor = Monitor & { trigger: StateTrigger }
type EventMonitor = Monitor & { trigger: EventTrigger }

const isState = (monitor: Monitor): monitor is StateMonitor =>
  monitor.trigger.kind === 'state'
const isEvent = (monitor: Monitor): monitor is EventMonitor =>
  monitor.trigger.kind === 'event'

/** A monitor's silence: when it began, and whether it was told of. */
type Silence = { since: number; told?: true }

/** How long `monitor`'s silence must last before its no-data notice. */
const silenceWindow = (monitor: StateMonitor) =>
  Math.max(monitor.trigger.for ?? 0, SILENT_AFTER_MS)

/**
 * Monitors told of together, in one no-data notice: one Familiar's, in one
 * room for one person, silent on one connection. `since` is when the first
 * of their silences began.
 */
export type SilentGroup = {
  connection: string
  since: number
  /** At least one. */
  monitors: Monitor[]
}

/** When `monitor` ends by itself at a time; undefined if it doesn't. */
const endsAt = (monitor: Monitor) =>
  typeof monitor.ends === 'number' ? monitor.ends : undefined

/**
 * How a resource is doing, kept in memory: a restart starts over. A webhook
 * has none, as a quiet one says nothing of its sender.
 */
export type ResourceHealth = {
  /** `waiting`: not read yet since the workspace opened. */
  status: 'ok' | 'failing' | 'waiting'
  /** When it last changed status. */
  since: number
  /** When failing, its own words. */
  message?: string
}

/** What a step did besides moving a monitor's state. */
type Stepped = { state: MonitorState | undefined; fired?: Occurrence }

const occurrenceOf = (
  monitor: Monitor,
  valueOf: (name: string) => JsonValue | undefined,
  now: number,
): Occurrence => ({
  id: crypto.randomUUID(),
  firedAt: now,
  values: Object.fromEntries(
    Object.keys(monitor.signals).map((name) => [name, valueOf(name) ?? null]),
  ),
})

/**
 * One state monitor's next state, from its current one and its signals' values:
 * inactive → pending (`when` holds; firing at once without `for`) →
 * firing (held for `for`) → inactive again once `resolved` holds. A
 * condition that reads an unknown value decides nothing, so the monitor
 * stays where it is. `changed` holds the names whose change this is.
 */
function step(
  monitor: StateMonitor,
  state: MonitorState | undefined,
  valueOf: (name: string) => JsonValue | undefined,
  changed: ReadonlySet<string>,
  now: number,
): Stepped {
  const { trigger } = monitor
  const when = () => evaluate(trigger.when, valueOf, changed)
  const fire = (): Stepped => {
    const occurrence = occurrenceOf(monitor, valueOf, now)
    return { state: { status: 'firing', occurrence }, fired: occurrence }
  }
  if (state?.status === 'pending') {
    const holds = when()
    if (holds === undefined) {
      return { state }
    }
    if (!holds) {
      return { state: undefined }
    }
    return now >= state.since + (trigger.for ?? 0) ? fire() : { state }
  }
  if (state?.status === 'firing') {
    // Firing holds while `when` holds or is unknown, whatever `resolved`
    // reads: otherwise overlapping conditions would resolve and refire on
    // every evaluation.
    if (when() !== false) {
      return { state }
    }
    const resolved = trigger.resolved
      ? evaluate(trigger.resolved, valueOf, changed)
      : true
    return resolved === true ? { state: undefined } : { state }
  }
  if (when() !== true) {
    return { state: undefined }
  }
  return trigger.for ? { state: { status: 'pending', since: now } } : fire()
}

/**
 * One event monitor's open runs after `message`, if one it hears came: a
 * match adds to the run with the same signal values, or fires, starting one
 * under `key`. `over` are the runs no longer open, whose counts are final.
 */
function hear(
  monitor: EventMonitor,
  runs: readonly Run[],
  message: WebhookMessage | undefined,
  valueOf: (name: string) => JsonValue | undefined,
  now: number,
): {
  open: Run[]
  over: Run[]
  fired?: { occurrence: Occurrence; key: string }
} {
  const isOpen = ({ last }: Run) => now < last + REPEAT_WITHIN_MS
  const open = runs.filter(isOpen)
  const over = runs.filter((run) => !isOpen(run))
  const { match } = monitor.trigger
  if (
    !message ||
    (match && evaluate(match, valueOf, new Set<string>()) !== true)
  ) {
    return { open, over }
  }
  const occurrence: Occurrence = {
    ...occurrenceOf(monitor, valueOf, now),
    ...(message.subject !== undefined &&
      monitor.trigger.on.subject === undefined && { subject: message.subject }),
  }
  // With no signals, only the message itself tells one from another.
  const key = canonical([
    message.subject ?? null,
    Object.keys(monitor.signals).length ? occurrence.values : message.value,
  ])
  const again = open.find((run) => run.key === key)
  return again
    ? {
        open: open.map((run) =>
          run === again ? { ...run, count: run.count + 1, last: now } : run,
        ),
        over,
      }
    : { open, over, fired: { occurrence, key } }
}

/** A read's text as a value: its JSON, or the text itself if it isn't JSON. */
export function readValue(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return text
  }
}

export type Evaluator = ReturnType<typeof createEvaluator>

type EvaluatorOptions = {
  /** Subscribes to an MCP resource until the returned function is called. */
  subscribe: McpResources['subscribe']
  now: () => number
  setTimer: SetTimer
  /**
   * Called in the commit that stores a firing, once per occurrence: where
   * delivery attaches, so it starts with the firing or not at all. Returns
   * the task that delivers it.
   */
  onFire: (
    tx: Tx,
    monitor: Monitor,
    occurrence: Occurrence,
  ) => Promise<TaskId<null>>
  /**
   * Called in the commit that first finds a resource a follow-up monitor's
   * `when` reads silent for longer than its window, with every other
   * monitor silent beside it and not told of yet: once per silence.
   */
  onSilent: (tx: Tx, group: SilentGroup) => Promise<void>
  /**
   * Called in the commit that closes events' runs, once per occurrence, with
   * their final counts. Comes before `onFire`, so it may read tasks.
   */
  onOver: (tx: Tx, runs: readonly Run[]) => Promise<void>
  /**
   * Called once a message to the webhook given is stored, or, with none,
   * once a change to what's watched or who may read it is.
   */
  onStored?: (webhook?: string) => void
  /** Hears what failed without stopping the evaluator. */
  report: (error: unknown) => void
}

/**
 * The one evaluator of a workspace: an actor with a serial mailbox. It is
 * the only writer of what it holds a copy of: configuration changes
 * (monitors, webhooks, a Familiar's removal) commit through `change`, and
 * it writes monitors' states and webhooks' values itself. Each message
 * changes values or what is watched, evaluates every monitor, commits the
 * transitions in one commit, and only then publishes the new values and
 * states. Restart is a reconcile, not a replay: stored states and values,
 * then resources' as they're read again.
 */
export function createEvaluator(harness: Harness, options: EvaluatorOptions) {
  const context = BACKGROUND_CONTEXT
  const { now } = options

  // What storage held when this mailbox last read or wrote it.
  let monitors: Monitor[] = []
  let webhooks: WebhooksState = { webhooks: {} }
  let states: Record<string, MonitorState> = {}
  /** As `MonitorStates.silences`. */
  let silences: Record<string, Silence> = {}
  /** Each webhook's values and each resource's in use, by source key; absent is unknown. */
  let values = new Map<string, JsonValue>()
  /** Each resource's in use, by source key. */
  const health = new Map<string, ResourceHealth>()
  /**
   * What ends each resource's subscription, by source key: the key's one
   * writer, its reads handled in this mailbox.
   */
  const subscriptions = new Map<string, () => void>()
  let cancelTimer: (() => void) | undefined
  let stopped = false
  let tail = Promise.resolve()

  /** Runs `work` after every message before it; rejects once stopped. */
  const send = <T>(work: () => Promise<T>): Promise<T> => {
    if (stopped) {
      return Promise.reject(new Error('Monitors have stopped.'))
    }
    const done = tail.then(() => (stopped ? undefined! : work()))
    tail = done.then(
      () => {},
      (error: unknown) => options.report(error),
    )
    return done
  }

  const setHealth = (
    key: string,
    status: ResourceHealth['status'],
    message?: string,
  ) => {
    const current = health.get(key)
    if (current?.status !== status || current.message !== message) {
      health.set(key, {
        status,
        since: current?.status === status ? current.since : now(),
        ...(message !== undefined && { message }),
      })
    }
  }

  /** A signal's value in `held`: undefined while unknown. */
  const valueIn = (held: ReadonlyMap<string, JsonValue>, ref: SignalRef) =>
    pick(held.get(sourceKey(ref)), ref.path)

  const advance = (
    monitor: StateMonitor,
    next: ReadonlyMap<string, JsonValue>,
    time: number,
  ) => {
    const { signals, trigger, id } = monitor
    const read = (name: string) => valueIn(next, signals[name]!)
    const names = signalsIn(trigger.when, 'changed')
    if (trigger.resolved) {
      names.push(...signalsIn(trigger.resolved, 'changed'))
    }
    const changed = new Set(
      names.filter((name) => {
        const before = valueIn(values, signals[name]!)
        const after = read(name)
        return (
          before !== undefined &&
          after !== undefined &&
          canonical(before) !== canonical(after)
        )
      }),
    )
    const first = step(monitor, states[id], read, changed, time)
    if (!changed.size) {
      return first
    }
    // A change lasts one instant. Settle the state before the next update.
    const settled = step(monitor, first.state, read, new Set(), time)
    return { state: settled.state, fired: first.fired ?? settled.fired }
  }

  /**
   * `monitor`'s silence in `held`: undefined unless it's follow-up, as a
   * device that's off is no news to one that may be missed, and while every
   * resource its `when` reads has a value there. Webhooks
   * are never silent: hearing nothing is normal for them. A resource with
   * no value, or a value its path picks nothing from (a renamed entity), is
   * silent. `since` is the earliest health `since` of the silent ones, or
   * `time` for one with no health yet; `waiting` while one hasn't been read
   * since the workspace opened, which decides nothing yet. `connection` is
   * the first silent one's.
   */
  const silenceOf = (
    held: ReadonlyMap<string, JsonValue>,
    monitor: StateMonitor,
    time: number,
  ) => {
    if (monitor.proactivity !== 'follow-up') {
      return undefined
    }
    const refs = [...new Set(signalsIn(monitor.trigger.when))].flatMap(
      (name) => {
        const ref = monitor.signals[name]!
        return 'resource' in ref && valueIn(held, ref) === undefined
          ? [ref]
          : []
      },
    )
    const [first] = refs
    if (!first) {
      return undefined
    }
    const keys = refs.map(sourceKey)
    return {
      connection: first.connection,
      since: Math.min(
        ...keys.map((key) =>
          held.has(key) ? time : (health.get(key)?.since ?? time),
        ),
      ),
      // Not yet read, or read again from the start, as after a reconnect.
      waiting: keys.some(
        (key) => (health.get(key)?.status ?? 'waiting') === 'waiting',
      ),
    }
  }

  /**
   * Ends the monitors whose time is up, with no record, evaluates the rest
   * against the values with `changes` applied, and commits what moved, with
   * `also` in the same commit. `event` is the one message event monitors
   * hear; without it they only close runs of repeats, as do monitors that
   * are gone. All is published only once the commit succeeds.
   */
  const evaluateAll = async (
    changes: Map<string, JsonValue | undefined>,
    also?: (tx: Tx) => Promise<void>,
    event?: { webhook: string; message: WebhookMessage },
  ) => {
    const nextValues = new Map(values)
    for (const [key, value] of changes) {
      if (value === undefined) {
        nextValues.delete(key)
      } else {
        nextValues.set(key, value)
      }
    }

    const time = now()
    const hasEnded = (monitor: Monitor) => (endsAt(monitor) ?? Infinity) <= time
    const ending = monitors.filter(hasEnded)
    const lasting = monitors.filter((monitor) => !hasEnded(monitor))
    const next: Record<string, MonitorState> = {}
    const fired: [Monitor, Occurrence, key?: string][] = []
    const nextSilences: Record<string, Silence> = {}
    /** Silences not told of yet, by what would share a notice. */
    const untold = new Map<string, SilentGroup & { due: boolean }>()
    // A gone monitor's runs are over: nothing can add to them.
    const ids = new Set(lasting.map(({ id }) => id))
    const closed = Object.entries(states).flatMap(([id, state]) =>
      state.status === 'repeating' && !ids.has(id) ? state.runs : [],
    )
    for (const monitor of lasting.filter(isEvent)) {
      const { trigger, signals, id } = monitor
      const state = states[id]
      const heard =
        event?.webhook === trigger.on.webhook &&
        (trigger.on.subject === undefined ||
          trigger.on.subject === event.message.subject)
          ? event.message
          : undefined
      const outcome = hear(
        monitor,
        state?.status === 'repeating' ? state.runs : [],
        heard,
        (name) =>
          readsMessage(trigger, signals[name]!)
            ? pick(heard?.value, signals[name]!.path)
            : valueIn(nextValues, signals[name]!),
        time,
      )
      if (outcome.open.length) {
        next[id] = { status: 'repeating', runs: outcome.open }
      }
      if (outcome.fired) {
        fired.push([monitor, outcome.fired.occurrence, outcome.fired.key])
      }
      closed.push(...outcome.over)
    }
    for (const monitor of lasting.filter(isState)) {
      const { state, fired: occurrence } = advance(monitor, nextValues, time)
      if (occurrence) {
        fired.push([monitor, occurrence])
      }
      if (state) {
        next[monitor.id] = state
      }

      // A silence is kept from when it began, and told of once.
      const silence = silenceOf(nextValues, monitor, time)
      if (silence === undefined) {
        continue
      }
      // A resource not yet read starts no silence.
      if (silence.waiting && !silences[monitor.id]) {
        continue
      }
      const kept = silences[monitor.id] ?? { since: silence.since }
      nextSilences[monitor.id] = kept
      if (kept.told || silence.waiting) {
        continue
      }
      const { connection } = silence
      const { familiar, room, creator } = monitor
      const key = canonical([familiar, room, creator?.id ?? null, connection])
      const group = untold.get(key)
      untold.set(key, {
        connection,
        since: Math.min(kept.since, group?.since ?? Infinity),
        monitors: [...(group?.monitors ?? []), monitor],
        due: group?.due || time >= kept.since + silenceWindow(monitor),
      })
    }
    // One long enough to tell of takes the rest of its group with it, so a
    // lost connection is one notice, however many monitors read it.
    const silenced = [...untold.values()].filter(({ due }) => due)
    for (const { id } of silenced.flatMap(({ monitors }) => monitors)) {
      nextSilences[id] = { since: nextSilences[id]!.since, told: true }
    }

    if (
      also ||
      ending.length > 0 ||
      fired.length > 0 ||
      JSON.stringify(next) !== JSON.stringify(states) ||
      JSON.stringify(nextSilences) !== JSON.stringify(silences)
    ) {
      await harness.commit(async (tx) => {
        for (const { familiar, id } of ending) {
          endMonitor(await familiarDoc(tx, Monitors, familiar), id)
        }
        await options.onOver(tx, closed)
        for (const [monitor, occurrence, key] of fired) {
          const task = await options.onFire(tx, monitor, occurrence)
          if (key !== undefined) {
            const state = next[monitor.id]
            next[monitor.id] = {
              status: 'repeating',
              runs: [
                ...(state?.status === 'repeating' ? state.runs : []),
                { task, key, count: 1, last: time },
              ],
            }
          }
        }
        for (const { connection, since, monitors } of silenced) {
          await options.onSilent(tx, { connection, since, monitors })
        }
        const doc = await tx.doc(MonitorStates)
        doc.states = next
        doc.silences = nextSilences
        await also?.(tx)
      }, context)
    }
    monitors = lasting
    values = nextValues
    states = next
    silences = nextSilences
    armTimer(time)
    if (ending.length) {
      reconcileSubscriptions()
    }
  }

  /**
   * One timer, for the earliest deadline after `time`, the evaluation's:
   * a `for` window's end, a run of repeats closing, a silence growing long
   * enough to tell of, or a monitor's own end (one already due runs at
   * once). Each is derived from what's stored, so a restart arms them again.
   */
  const armTimer = (time: number) => {
    cancelTimer?.()
    cancelTimer = undefined
    const ends = monitors.flatMap((monitor) => {
      const state = states[monitor.id]
      const silence = silences[monitor.id]
      const deadlines = (
        isState(monitor)
          ? [
              state?.status === 'pending'
                ? state.since + (monitor.trigger.for ?? 0)
                : 0,
              silence && !silence.told
                ? silence.since + silenceWindow(monitor)
                : 0,
            ]
          : state?.status === 'repeating'
            ? state.runs.map(({ last }) => last + REPEAT_WITHIN_MS)
            : []
      ).filter((end) => end > time)
      // One already due runs at once.
      const ends = endsAt(monitor)
      return ends === undefined ? deadlines : [...deadlines, ends]
    })
    if (ends.length > 0 && !stopped) {
      cancelTimer = options.setTimer(
        () => void send(() => evaluateAll(new Map())).catch(() => {}),
        Math.min(LONGEST_TIMER_MS, Math.max(0, Math.min(...ends) - now())),
        { background: false },
      )
    }
  }

  /**
   * Subscribes to the resource kept under `key`: the connection reads it
   * once it's subscribed and again on each change, and says when it's lost.
   * Each read is settled in the mailbox, unless its subscription has ended
   * by then: no monitor reads it, so it has no value to set.
   */
  const startSubscription = (key: string, resource: ResourceRef) => {
    let running = true
    setHealth(key, 'waiting')
    const unsubscribe = options.subscribe(resource, (read) => {
      void send(async () => {
        if (!running) {
          return
        }
        if (read.outcome === 'read') {
          setHealth(key, 'ok')
        } else {
          setHealth(key, 'failing', read.message)
        }
        await evaluateAll(
          new Map([
            [key, read.outcome === 'read' ? readValue(read.text) : undefined],
          ]),
        )
      }).catch(() => {})
    })
    return () => {
      running = false
      unsubscribe()
    }
  }

  /**
   * Subscriptions are derived: one per resource any monitor reads, however
   * many read it. Each starts when first wanted and ends, its value and
   * health dropped, once no monitor reads it.
   */
  const reconcileSubscriptions = () => {
    const wanted = new Map<string, ResourceRef>()
    for (const monitor of monitors) {
      for (const ref of Object.values(monitor.signals)) {
        if ('resource' in ref) {
          wanted.set(sourceKey(ref), {
            connection: ref.connection,
            uri: ref.resource,
          })
        }
      }
    }
    for (const [key, end] of subscriptions) {
      if (!wanted.has(key)) {
        end()
        subscriptions.delete(key)
        values.delete(key)
        health.delete(key)
      }
    }
    for (const [key, resource] of wanted) {
      if (!subscriptions.has(key) && !stopped) {
        subscriptions.set(key, startSubscription(key, resource))
      }
    }
  }

  const loadConfiguration = async () => {
    const registry = await harness.snapshot(Familiars, context)
    const all: Monitor[] = []
    for (const id of Object.keys(registry?.familiars ?? {})) {
      const doc = await readFamiliarDoc(
        harness,
        Monitors,
        Number(id) as FamiliarId,
        context,
      )
      all.push(...Object.values(doc?.monitors ?? {}))
    }
    monitors = all
    webhooks = (await harness.snapshot(Webhooks, context)) ?? { webhooks: {} }
  }

  const reconcile = async () => {
    await loadConfiguration()
    const changes = new Map<string, JsonValue | undefined>()
    for (const key of values.keys()) {
      const [kind, id] = key.split(' ')
      if (kind === 'webhook' && !webhookOf(webhooks, id!)) {
        changes.set(key, undefined)
      }
    }
    await evaluateAll(changes)
    reconcileSubscriptions()
  }

  const start = async () => {
    await loadConfiguration()
    const changes = new Map<string, JsonValue>()
    const stored = await harness.snapshot(MonitorStates, context)
    states = { ...stored?.states }
    silences = { ...stored?.silences }
    for (const webhook of Object.keys(webhooks.webhooks)) {
      const latest = await harness.snapshot(WebhookValues, webhook, context)
      for (const { subject, value } of latest?.values ?? []) {
        changes.set(
          sourceKey({ webhook, ...(subject !== undefined && { subject }) }),
          value,
        )
      }
    }
    await evaluateAll(changes)
    reconcileSubscriptions()
  }

  return {
    start: () => send(start),
    /**
     * Commits a change to what's watched (monitors, webhooks, a Familiar's
     * removal) and reconciles, in one turn of the mailbox, so nothing is
     * ever evaluated against the configuration before it.
     */
    change: <T>(
      commit: (tx: Tx) => Promise<T>,
      /**
       * Monitors the change added that start as firing, with no notice:
       * an automatic one whose `when` already holds, so the person hears
       * of the next change, not of what they just said.
       */
      quiet?: (result: T) => { id: string; values: Occurrence['values'] }[],
    ) =>
      send(async () => {
        // Seeds are stored in the change's own commit, so a restart
        // finds them firing too.
        const { result, seeded } = await harness.commit(async (tx) => {
          const result = await commit(tx)
          const seeded: Record<string, MonitorState> = {}
          for (const { id, values } of quiet?.(result) ?? []) {
            seeded[id] = {
              status: 'firing',
              occurrence: { id: crypto.randomUUID(), firedAt: now(), values },
            }
          }
          if (Object.keys(seeded).length) {
            const doc = await tx.doc(MonitorStates)
            doc.states = { ...doc.states, ...seeded }
          }
          return { result, seeded }
        }, context)
        Object.assign(states, seeded)
        await reconcile()
        options.onStored?.()
        return result
      }),
    /** Reads storage again: after a change committed elsewhere, such as a monitor that ended with its notice. */
    refresh: () => send(reconcile),
    /**
     * A message to the webhook `id`: its value stored and every monitor it
     * moves or fires, in one commit. Resolves once that's done; `unknown`
     * or `full` stored nothing.
     */
    receive: (id: string, message: WebhookMessage): Promise<Received> =>
      send(async () => {
        const { kind, subject, value } = message
        const about = { ...(subject !== undefined && { subject }) }
        if (!webhookOf(webhooks, id)) {
          return 'unknown'
        }
        const key = sourceKey({ webhook: id, ...about })
        if (!values.has(key)) {
          const stored = await harness.snapshot(WebhookValues, id, context)
          if (stored && stored.values.length >= WEBHOOK_LIMITS.subjects) {
            return 'full'
          }
        }
        await evaluateAll(
          new Map([[key, value]]),
          async (tx) => {
            const stored = await tx.doc(WebhookValues, id, null)
            const latest = { ...about, value, at: now() }
            const at = stored.values.findIndex(
              (known) => known.subject === subject,
            )
            if (at === -1) {
              stored.values.push(latest)
            } else {
              stored.values[at] = latest
            }
          },
          kind === 'event' ? { webhook: id, message } : undefined,
        )
        options.onStored?.(id)
        return 'stored'
      }),
    /**
     * Resolves once every message sent so far is done: what a replay waits
     * for after moving its clock. Stopped, nothing more will run.
     */
    settled: () => send(async () => {}).catch(() => {}),
    /**
     * `ref`'s latest value as the evaluator holds it; undefined while
     * unknown.
     */
    valueOf: (ref: SignalRef) => valueIn(values, ref),
    /** Each resource's health, by source key. */
    health: () => Object.fromEntries(health),
    /** Every monitor, as last committed. */
    monitors: () => monitors,
    /** Monitors' states as last committed. */
    states: () => states,
    /** Stops for good: no timer, no subscriptions, no more messages. */
    stop: () => {
      stopped = true
      cancelTimer?.()
      for (const end of subscriptions.values()) {
        end()
      }
      subscriptions.clear()
    },
  }
}
