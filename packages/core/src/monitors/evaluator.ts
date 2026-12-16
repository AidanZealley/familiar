import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineDoc,
  type Harness,
  type JsonObject,
  type SetTimer,
  type Tx,
} from '@earendil-works/pi-durable'
import type { ToolRead, ToolRunsApi } from '../tool-runs/index.ts'
import {
  Familiars,
  readFamiliarDoc,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { canonical, evaluate, pick } from './conditions.ts'
import {
  Monitors,
  type Monitor,
  type MonitorState,
  type Occurrence,
} from './monitors.ts'
import {
  granted,
  PushedValues,
  signalKey,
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
}>({
  kind: 'familiar.monitors.states',
  version: 1,
  scope: 'session',
  initial: () => ({ states: {} }),
  checkpointWhen: () => true,
})

/** How often a polled source is read. */
export const POLL_EVERY_MS = 60_000

/** How a source is doing, kept in memory: a restart starts over. */
export type SourceHealth = {
  /** `waiting`: nothing yet since the workspace opened. */
  status: 'ok' | 'failing' | 'waiting'
  /** When it last changed status. */
  since: number
  /** A failing read's own words. */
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
  // Without `resolved`, it resolves once `when` is known not to hold.
  const resolved = monitor.resolved
    ? evaluate(monitor.resolved, valueOf, changed)
    : when() === false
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
  read: ToolRunsApi['read']
  now: () => number
  setTimer: SetTimer
  /**
   * Called in the commit that stores a firing, once per occurrence: where
   * delivery attaches, so it starts with the firing or not at all.
   */
  onFire?: (tx: Tx, monitor: Monitor, occurrence: Occurrence) => Promise<void>
  /** Hears what failed without stopping the evaluator. */
  report: (error: unknown) => void
}

/** What a poller reads, and through which Familiars, any that can. */
type Poll = { tool: string; args: JsonObject; familiars: FamiliarId[] }

/**
 * The one evaluator of a workspace: an actor with a serial mailbox. It
 * alone holds the latest value of each source, runs `for` windows and
 * pollers, and writes monitors' states and pushed values. Each message
 * changes values or what is watched, then evaluates every monitor and
 * commits the transitions in one commit. Restart is a reconcile, not a
 * replay: stored states and values, then polled ones as they're read.
 */
export function createEvaluator(harness: Harness, options: EvaluatorOptions) {
  const context = BACKGROUND_CONTEXT
  const { now } = options

  // Read from storage by `reconcile`, so always what it last committed.
  let monitors: Monitor[] = []
  let sources: SourcesState = { sources: {} }
  let states: Record<string, MonitorState> = {}
  /** The latest value of each source in use, by source key; absent is unknown. */
  const values = new Map<string, JsonValue>()
  const health = new Map<string, SourceHealth>()
  /** Running pollers by source key, with what they read now. */
  const pollers = new Map<string, Poll & { stop(): void }>()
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

  /** A monitor's signal now: undefined while unknown, or no longer its Familiar's. */
  const valueOf = (monitor: Monitor, ref: SignalRef) =>
    'source' in ref && !granted(sources, ref.source, monitor.familiar)
      ? undefined
      : pick(values.get(sourceKey(ref)), ref.path)

  /**
   * Sets sources' values, then evaluates every monitor and commits what
   * moved, with `also` in the same commit.
   */
  const evaluateAll = async (
    changes: Map<string, JsonValue | undefined>,
    also?: (tx: Tx) => Promise<void>,
  ) => {
    // A change is from one known value to another.
    const changedKeys = new Set<string>()
    for (const monitor of monitors) {
      for (const ref of Object.values(monitor.signals)) {
        const key = sourceKey(ref)
        if (!changes.has(key)) {
          continue
        }
        const before = pick(values.get(key), ref.path)
        const after = pick(changes.get(key), ref.path)
        if (
          before !== undefined &&
          after !== undefined &&
          canonical(before) !== canonical(after)
        ) {
          changedKeys.add(signalKey(ref))
        }
      }
    }
    for (const [key, value] of changes) {
      if (value === undefined) {
        values.delete(key)
      } else {
        values.set(key, value)
      }
    }

    const time = now()
    const next: Record<string, MonitorState> = {}
    const fired: [Monitor, Occurrence][] = []
    for (const monitor of monitors) {
      const read = (name: string) => valueOf(monitor, monitor.signals[name]!)
      const changed = new Set(
        Object.entries(monitor.signals)
          .filter(([, ref]) => changedKeys.has(signalKey(ref)))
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
    }

    if (
      also ||
      fired.length > 0 ||
      JSON.stringify(next) !== JSON.stringify(states)
    ) {
      await harness.commit(async (tx) => {
        ;(await tx.doc(MonitorStates)).states = next
        for (const [monitor, occurrence] of fired) {
          await options.onFire?.(tx, monitor, occurrence)
        }
        await also?.(tx)
      }, context)
      states = next
    }
    armTimer()
    reconcilePollers()
  }

  /** One timer, for the earliest `for` window still to end. */
  const armTimer = () => {
    cancelTimer?.()
    cancelTimer = undefined
    const time = now()
    const ends = monitors.flatMap((monitor) => {
      const state = states[monitor.id]
      const end =
        state?.status === 'pending' ? state.since + (monitor.for ?? 0) : 0
      return end > time ? [end] : []
    })
    if (ends.length > 0 && !stopped) {
      cancelTimer = options.setTimer(
        () => void send(() => evaluateAll(new Map())).catch(() => {}),
        Math.min(...ends) - time,
        { background: false },
      )
    }
  }

  /** Reads `poll` through the first of its Familiars that can. */
  const readPoll = async (poll: Poll): Promise<ToolRead> => {
    let result: ToolRead = { outcome: 'unavailable' }
    for (const familiar of poll.familiars) {
      result = await options.read({
        familiar,
        tool: poll.tool,
        args: poll.args,
      })
      if (result.outcome !== 'unavailable') {
        break
      }
    }
    return result
  }

  const startPoller = (key: string, poll: Poll) => {
    let cancel: (() => void) | undefined
    let running = true
    const poller = {
      ...poll,
      stop: () => {
        running = false
        cancel?.()
      },
    }
    const tick = async () => {
      const result = await readPoll(poller).catch(
        (error: unknown): ToolRead => ({
          outcome: 'failed',
          ...(error instanceof Error && { message: error.message }),
        }),
      )
      // Lands only while a poller for this source still runs: a source no
      // longer watched has no value to set.
      await send(async () => {
        if (!pollers.has(key)) {
          return
        }
        if (result.outcome === 'read') {
          setHealth(key, 'ok')
        } else {
          setHealth(
            key,
            'failing',
            result.outcome === 'failed'
              ? result.message
              : "The tool is not one of its Familiars' read-only tools now.",
          )
        }
        await evaluateAll(
          new Map([
            [
              key,
              result.outcome === 'read' ? readValue(result.text) : undefined,
            ],
          ]),
        )
      }).catch(() => {})
      if (running) {
        cancel = options.setTimer(() => void tick(), POLL_EVERY_MS, {
          background: false,
        })
      }
    }
    pollers.set(key, poller)
    setHealth(key, 'waiting')
    void tick()
  }

  /**
   * Pollers are derived: one per polled source any monitor reads, read
   * through any of those monitors' Familiars. Ten monitors on one sensor
   * make one call.
   */
  const reconcilePollers = () => {
    const wanted = new Map<string, Poll>()
    for (const monitor of monitors) {
      for (const ref of Object.values(monitor.signals)) {
        if ('tool' in ref) {
          const key = sourceKey(ref)
          const poll = wanted.get(key) ?? {
            tool: ref.tool,
            args: ref.args,
            familiars: [],
          }
          if (!poll.familiars.includes(monitor.familiar)) {
            poll.familiars.push(monitor.familiar)
          }
          wanted.set(key, poll)
        }
      }
    }
    for (const [key, poller] of pollers) {
      if (!wanted.has(key)) {
        poller.stop()
        pollers.delete(key)
        values.delete(key)
        health.delete(key)
      }
    }
    for (const [key, poll] of wanted) {
      const running = pollers.get(key)
      if (running) {
        running.familiars = poll.familiars
      } else if (!stopped) {
        startPoller(key, poll)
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
      states = {
        ...(await harness.snapshot(MonitorStates, context))?.states,
      }
      loaded = true
    }
    const changes = new Map<string, JsonValue | undefined>()
    for (const key of health.keys()) {
      const [kind, id] = key.split(' ')
      if (kind === 'webhook' && !sources.sources[id!]) {
        changes.set(key, undefined)
        health.delete(key)
      }
    }
    for (const id of Object.keys(sources.sources)) {
      const key = `webhook ${id}`
      if (!health.has(key)) {
        const stored = await harness.snapshot(PushedValues, id, context)
        if (stored?.value !== undefined) {
          values.set(key, stored.value)
        }
        health.set(key, { status: 'waiting', since: now() })
      }
    }
    await evaluateAll(changes)
  }

  return {
    /** Re-reads what's watched: call after changing monitors or sources. */
    reconcile: () => send(reconcile),
    /**
     * A webhook source's new value, stored if it changed and evaluated, in
     * one commit. Resolves once both are done.
     */
    push: (id: string, value: JsonValue) =>
      send(async () => {
        const key = `webhook ${id}`
        if (!sources.sources[id]) {
          return
        }
        setHealth(key, 'ok')
        if (canonical(values.get(key)) === canonical(value)) {
          return
        }
        await evaluateAll(new Map([[key, value]]), async (tx) => {
          // Removed meanwhile, its value is retired with it.
          if ((await tx.doc(Sources)).sources[id]) {
            const stored = await tx.doc(PushedValues, id, null)
            stored.value = value
            stored.at = now()
          }
        })
      }),
    /** A signal's current value as the evaluator holds it, for a dry run. */
    valueOf: (monitor: Monitor, ref: SignalRef) => valueOf(monitor, ref),
    /** Each source's health, by source key. */
    health: () => Object.fromEntries(health),
    /** Monitors' states as last committed. */
    states: () => states,
    /** Stops for good: no timer, no pollers, no more messages. */
    stop: () => {
      stopped = true
      cancelTimer?.()
      for (const poller of pollers.values()) {
        poller.stop()
      }
      pollers.clear()
    },
  }
}

export type Evaluator = ReturnType<typeof createEvaluator>
