import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineDoc,
  type Harness,
  type SetTimer,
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
  type Monitor,
  type MonitorState,
  type Occurrence,
} from './monitors.ts'
import {
  PushedValues,
  sourceOf,
  sourceKey,
  Sources,
  type SignalRef,
  type SourcesState,
} from './sources.ts'

/**
 * Where each monitor is, by monitor ID: the transitions the evaluator
 * stored. Written only by the evaluator. Kept across restarts, so `for`
 * windows survive one.
 */
export const MonitorStates = defineDoc<{
  states: Record<string, MonitorState>
  /**
   * Monitors whose `when` reads a resource with no value now, by ID: when
   * the silence began and whether its no-data notice went out. Kept across restarts, so a
   * long silence isn't timed from each one; dropped once each has a value
   * again, so each silence is told of once.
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
 * How long a monitor below follow-up must hear nothing before it's told
 * of: long enough that a device that's simply off overnight isn't news.
 */
export const LONG_SILENCE_MS = 24 * 60 * 60_000

/** The longest delay setTimeout keeps; a longer wait wakes early and re-arms. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/** A monitor's silence: when it began, and whether it was told of. */
export type Silence = { since: number; told?: true }

/** How long `monitor`'s silence must last before its no-data notice. */
const silenceWindow = (monitor: Monitor) =>
  Math.max(
    monitor.for ?? 0,
    monitor.proactivity === 'follow-up' ? SILENT_AFTER_MS : LONG_SILENCE_MS,
  )

/** When `monitor` ends by itself at a time; undefined if it doesn't. */
const endsAt = (monitor: Monitor) =>
  typeof monitor.ends === 'number' ? monitor.ends : undefined

/** How a source is doing, kept in memory: a restart starts over. */
export type SourceHealth = {
  /**
   * `waiting`: nothing yet since the workspace opened, nor stored. Only a
   * resource is ever `failing`: a quiet webhook says nothing of its sender.
   */
  status: 'ok' | 'failing' | 'waiting'
  /** When it last changed status. */
  since: number
  /** A failing resource's own words. */
  message?: string
}

/** What a step did besides moving a monitor's state. */
type Stepped = { state: MonitorState | undefined; fired?: Occurrence }

/**
 * One monitor's next state, from its current one and its signals' values:
 * inactive → pending (`when` holds; firing at once without `for`) →
 * firing (held for `for`) → inactive again once `resolved` holds. A
 * condition that reads an unknown value decides nothing, so the monitor
 * stays where it is. `changed` holds the names whose change this is.
 */
export function step(
  monitor: Monitor,
  state: MonitorState | undefined,
  valueOf: (name: string) => JsonValue | undefined,
  changed: ReadonlySet<string>,
  now: number,
): Stepped {
  const when = () => evaluate(monitor.when, valueOf, changed)
  const fire = (): Stepped => {
    const occurrence: Occurrence = {
      id: crypto.randomUUID(),
      firedAt: now,
      values: Object.fromEntries(
        Object.keys(monitor.signals).map((name) => [
          name,
          valueOf(name) ?? null,
        ]),
      ),
    }
    return { state: { status: 'firing', occurrence }, fired: occurrence }
  }
  if (state === undefined) {
    if (when() !== true) {
      return { state }
    }
    return monitor.for ? { state: { status: 'pending', since: now } } : fire()
  }
  if (state.status === 'pending') {
    const holds = when()
    if (holds === undefined) {
      return { state }
    }
    if (!holds) {
      return { state: undefined }
    }
    return now >= state.since + (monitor.for ?? 0) ? fire() : { state }
  }
  // Firing holds while `when` holds or is unknown, whatever `resolved`
  // reads: otherwise overlapping conditions would resolve and refire on
  // every evaluation.
  const holds = when()
  if (holds !== false) {
    return { state }
  }
  const resolved = monitor.resolved
    ? evaluate(monitor.resolved, valueOf, changed)
    : true
  return resolved === true ? { state: undefined } : { state }
}

/** A read's text as a value: its JSON, or the text itself if it isn't JSON. */
export function readValue(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return text
  }
}

export type EvaluatorOptions = {
  /** Subscribes to an MCP resource until the returned function is called. */
  subscribe: McpResources['subscribe']
  now: () => number
  setTimer: SetTimer
  /**
   * Called in the commit that stores a firing, once per occurrence: where
   * delivery attaches, so it starts with the firing or not at all.
   */
  onFire?: (tx: Tx, monitor: Monitor, occurrence: Occurrence) => Promise<void>
  /**
   * Called in the commit that first finds a resource a monitor's `when`
   * reads silent for longer than its window, once per silence: `since` is
   * when it began.
   */
  onSilent?: (tx: Tx, monitor: Monitor, since: number) => Promise<void>
  /** Hears what failed without stopping the evaluator. */
  report: (error: unknown) => void
}

/**
 * The one evaluator of a workspace: an actor with a serial mailbox. It is
 * the only writer of what it holds a copy of: configuration changes
 * (monitors, sources, a Familiar's removal) commit through `change`, and
 * it writes monitors' states and pushed values itself. Each message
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
  let sources: SourcesState = { sources: {} }
  let states: Record<string, MonitorState> = {}
  /** As `MonitorStates.silences`. */
  let silences: Record<string, Silence> = {}
  /** The latest value of each source in use, by source key; absent is unknown. */
  let values = new Map<string, JsonValue>()
  const health = new Map<string, SourceHealth>()
  /**
   * What ends each resource's subscription, by source key: the key's one
   * writer, its reads handled in this mailbox.
   */
  const subscriptions = new Map<string, () => void>()
  let cancelTimer: (() => void) | undefined
  let loaded = false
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
    status: SourceHealth['status'],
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

  /**
   * `monitor`'s silence in `held`: undefined while every resource its
   * `when` reads has a value there (that alone ends a silence). Webhooks
   * are never silent: hearing nothing is normal for them. A resource with
   * no value, or a value its path picks nothing from (a renamed entity), is
   * silent. `since` is the earliest health `since` of the silent ones, or
   * `time` for one with no health yet; `waiting` while one hasn't been read
   * since the workspace opened, which decides nothing yet.
   */
  const silenceOf = (
    held: ReadonlyMap<string, JsonValue>,
    monitor: Monitor,
    time: number,
  ) => {
    const keys = [...new Set(signalsIn(monitor.when))].flatMap((name) => {
      const ref = monitor.signals[name]!
      return 'resource' in ref && valueIn(held, ref) === undefined
        ? [sourceKey(ref)]
        : []
    })
    if (keys.length === 0) {
      return undefined
    }
    return {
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
   * Evaluates every monitor against the values with `changes` applied, and
   * commits what moved, with `also` in the same commit. Values and states
   * are published only once that commit succeeds.
   */
  const evaluateAll = async (
    changes: Map<string, JsonValue | undefined>,
    also?: (tx: Tx) => Promise<void>,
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
    const next: Record<string, MonitorState> = {}
    const fired: [Monitor, Occurrence][] = []
    const nextSilences: Record<string, Silence> = {}
    const silenced: [Monitor, number][] = []
    for (const monitor of monitors) {
      const read = (name: string) => valueIn(nextValues, monitor.signals[name]!)
      // A change is from one known value to another.
      const changed = new Set(
        Object.entries(monitor.signals)
          .filter(([, ref]) => {
            const before = valueIn(values, ref)
            const after = valueIn(nextValues, ref)
            return (
              before !== undefined &&
              after !== undefined &&
              canonical(before) !== canonical(after)
            )
          })
          .map(([name]) => name),
      )
      let state: MonitorState | undefined = states[monitor.id]
      // Then once with nothing changing, so `changed` is only a moment.
      for (const moment of [changed, new Set<string>()]) {
        const stepped = step(monitor, state, read, moment, time)
        state = stepped.state
        if (stepped.fired) {
          fired.push([monitor, stepped.fired])
        }
      }
      if (state) {
        next[monitor.id] = state
      }

      // A silence is kept from when it began, and told of once.
      const silence = silenceOf(nextValues, monitor, time)
      if (silence === undefined) {
        continue
      }
      // A source not yet heard from starts no silence.
      if (silence.waiting && !silences[monitor.id]) {
        continue
      }
      const kept = silences[monitor.id] ?? { since: silence.since }
      if (
        !kept.told &&
        !silence.waiting &&
        time >= kept.since + silenceWindow(monitor)
      ) {
        nextSilences[monitor.id] = { since: kept.since, told: true }
        silenced.push([monitor, kept.since])
      } else {
        nextSilences[monitor.id] = kept
      }
    }

    if (
      also ||
      fired.length > 0 ||
      JSON.stringify(next) !== JSON.stringify(states) ||
      JSON.stringify(nextSilences) !== JSON.stringify(silences)
    ) {
      await harness.commit(async (tx) => {
        const doc = await tx.doc(MonitorStates)
        doc.states = next
        doc.silences = nextSilences
        for (const [monitor, occurrence] of fired) {
          await options.onFire?.(tx, monitor, occurrence)
        }
        for (const [monitor, since] of silenced) {
          await options.onSilent?.(tx, monitor, since)
        }
        await also?.(tx)
      }, context)
    }
    values = nextValues
    states = next
    silences = nextSilences
    armTimer(time)
    reconcileSubscriptions()
  }

  /**
   * One timer, for the earliest deadline after `time`, the evaluation's:
   * a `for` window's end, a silence growing long enough to tell of, or a
   * retirement (one already due runs at once). Each is
   * derived from what's stored, so a restart arms them again.
   */
  const armTimer = (time: number) => {
    cancelTimer?.()
    cancelTimer = undefined
    const ends = monitors.flatMap((monitor) => {
      const state = states[monitor.id]
      const silence = silences[monitor.id]
      const deadlines = [
        state?.status === 'pending' ? state.since + (monitor.for ?? 0) : 0,
        silence && !silence.told ? silence.since + silenceWindow(monitor) : 0,
      ].filter((end) => end > time)
      // One already due runs at once.
      const ends = endsAt(monitor)
      return ends === undefined ? deadlines : [...deadlines, ends]
    })
    if (ends.length > 0 && !stopped) {
      cancelTimer = options.setTimer(
        () => void send(due).catch(() => {}),
        Math.min(LONGEST_TIMER_MS, Math.max(0, Math.min(...ends) - now())),
        { background: false },
      )
    }
  }

  /**
   * The timer's message: ends the monitors whose time is up, with no
   * record, then reads storage again; otherwise evaluates as time has
   * moved.
   */
  const due = async () => {
    const time = now()
    const ending = monitors.filter(
      (monitor) => (endsAt(monitor) ?? Infinity) <= time,
    )
    if (ending.length === 0) {
      return evaluateAll(new Map())
    }
    await harness.commit(async (tx) => {
      for (const { familiar, id } of ending) {
        endMonitor(await familiarDoc(tx, Monitors, familiar), id)
      }
    }, context)
    await reconcile()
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

  /**
   * Reads monitors and sources from storage, as they are now, then
   * evaluates. On open it also reads the stored states and pushed values.
   */
  const reconcile = async () => {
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
    sources = (await harness.snapshot(Sources, context)) ?? { sources: {} }
    if (!loaded) {
      const stored = await harness.snapshot(MonitorStates, context)
      states = { ...stored?.states }
      silences = { ...stored?.silences }
      loaded = true
    }
    const changes = new Map<string, JsonValue | undefined>()
    for (const key of health.keys()) {
      const [kind, id] = key.split(' ')
      if (kind === 'webhook' && !sourceOf(sources, id!)) {
        changes.set(key, undefined)
        health.delete(key)
      }
    }
    for (const id of Object.keys(sources.sources)) {
      const key = `webhook ${id}`
      if (!health.has(key)) {
        // A stored value is one the source pushed: it's ok, not waiting.
        const { value } =
          (await harness.snapshot(PushedValues, id, context)) ?? {}
        if (value !== undefined) {
          changes.set(key, value)
        }
        health.set(key, {
          status: value === undefined ? 'waiting' : 'ok',
          since: now(),
        })
      }
    }
    await evaluateAll(changes)
  }

  return {
    /** Reads what's stored and evaluates: on open. */
    start: () => send(reconcile),
    /**
     * Commits a change to what's watched (monitors, sources, a Familiar's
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
        return result
      }),
    /** Reads storage again: after a change committed elsewhere, such as a monitor that ended with its notice. */
    refresh: () => send(reconcile),
    /**
     * A webhook source's new value, stored if it changed and evaluated, in
     * one commit. Resolves once both are done.
     */
    push: (id: string, value: JsonValue) =>
      send(async () => {
        const key = `webhook ${id}`
        if (!sourceOf(sources, id)) {
          return
        }
        setHealth(key, 'ok')
        if (canonical(values.get(key)) === canonical(value)) {
          return
        }
        await evaluateAll(new Map([[key, value]]), async (tx) => {
          const stored = await tx.doc(PushedValues, id, null)
          stored.value = value
          stored.at = now()
        })
      }),
    /**
     * Resolves once every message sent so far is done: what a replay waits
     * for after moving its clock. Stopped, nothing more will run.
     */
    settled: () => send(async () => {}).catch(() => {}),
    /**
     * `ref`'s source's whole value as the evaluator holds it, before its
     * path picks from it; undefined while unknown.
     */
    sourceValue: (ref: SignalRef) => values.get(sourceKey(ref)),
    /** Each source's health, by source key. */
    health: () => Object.fromEntries(health),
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

export type Evaluator = ReturnType<typeof createEvaluator>
