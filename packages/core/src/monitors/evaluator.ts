import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineDoc,
  type Harness,
  type JsonObject,
  type SetTimer,
  type Tx,
} from '@earendil-works/pi-durable'
import type { McpResources } from '../mcp/manager.ts'
import type { ToolRead, ToolRunsApi } from '../tool-runs/index.ts'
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
  Sources,
  valueKey,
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
   * Monitors whose `when` reads nothing now, by ID: when the silence began
   * and whether its no-data notice went out. Kept across restarts, so a
   * long silence isn't timed from each one; dropped once every `when`
   * signal has a value again, so each silence is told of once.
   */
  silences?: Record<string, Silence>
}>({
  kind: 'familiar.monitors.states',
  version: 1,
  scope: 'session',
  initial: () => ({ states: {} }),
  checkpointWhen: () => true,
})

/** How often a polled source is read. */
export const POLL_EVERY_MS = 60_000

/**
 * The least silence a no-data notice waits for, whatever a monitor's
 * `for`: a few missed polls, so one failed read, or a poller that hasn't
 * read yet, is never news.
 */
export const SILENT_AFTER_MS = 5 * POLL_EVERY_MS

/**
 * How long a monitor below follow-up must read nothing before it's told
 * of: long enough that a device that's simply off overnight isn't news.
 */
export const LONG_SILENCE_MS = 24 * 60 * 60_000

/** The longest delay setTimeout keeps; a longer wait wakes early and re-arms. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/** A monitor's silence: when it began, and whether it was told of. */
export type Silence = { since: number; told?: true }

/** How long `monitor`'s `when` must read nothing before its no-data notice. */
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
  /** `waiting`: nothing yet since the workspace opened, nor stored. */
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
  read: ToolRunsApi['read']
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
   * Called in the commit that first finds a monitor's `when` reading
   * nothing for longer than its window, once per silence: `since` is when
   * it began.
   */
  onSilent?: (tx: Tx, monitor: Monitor, since: number) => Promise<void>
  /** Hears what failed without stopping the evaluator. */
  report: (error: unknown) => void
}

/** What a poller reads, through its one Familiar's access. */
type Poll = { familiar: FamiliarId; tool: string; args: JsonObject }

/** A running poller or subscription: what writes one value key. */
type Reader = { stop(): void }

/**
 * The one evaluator of a workspace: an actor with a serial mailbox. It is
 * the only writer of what it holds a copy of: configuration changes
 * (monitors, sources, a Familiar's removal) commit through `change`, and
 * it writes monitors' states and pushed values itself. Each message
 * changes values or what is watched, evaluates every monitor, commits the
 * transitions in one commit, and only then publishes the new values and
 * states. Restart is a reconcile, not a replay: stored states and values,
 * then polled and subscribed ones as they're read.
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
  /** The latest value of each source in use, by value key; absent is unknown. */
  let values = new Map<string, JsonValue>()
  const health = new Map<string, SourceHealth>()
  /**
   * Running pollers and subscriptions by value key: each key's one writer,
   * its results handled in this mailbox.
   */
  const readers = new Map<string, Reader>()
  /** Each poll under way: its read, then its result's turn in the mailbox. */
  const polling = new Set<Promise<void>>()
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

  /** A monitor's signal in `held`: undefined while unknown. */
  const valueIn = (
    held: ReadonlyMap<string, JsonValue>,
    monitor: Monitor,
    ref: SignalRef,
  ) => pick(held.get(valueKey(monitor.familiar, ref)), ref.path)

  /**
   * `monitor`'s silence in `held`: undefined while every signal its `when`
   * reads has a value there (that alone ends a silence). A source with no
   * value, or a value its path picks nothing from (a renamed entity), is
   * silent. `since` is the earliest health `since` of the silent sources,
   * or `time` for one with no health yet; `waiting` while one hasn't been
   * read since the workspace opened, which decides nothing yet.
   */
  const silenceOf = (
    held: ReadonlyMap<string, JsonValue>,
    monitor: Monitor,
    time: number,
  ) => {
    const keys = [...new Set(signalsIn(monitor.when))].flatMap((name) => {
      const ref = monitor.signals[name]!
      return valueIn(held, monitor, ref) === undefined
        ? [valueKey(monitor.familiar, ref)]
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
      const read = (name: string) =>
        valueIn(nextValues, monitor, monitor.signals[name]!)
      // A change is from one known value to another.
      const changed = new Set(
        Object.entries(monitor.signals)
          .filter(([, ref]) => {
            const before = valueIn(values, monitor, ref)
            const after = valueIn(nextValues, monitor, ref)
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
    reconcileReaders()
  }

  /**
   * One timer, for the earliest deadline after `time`, the evaluation's:
   * a `for` window's end, a follow-up monitor's silence growing long enough
   * to tell of, or a retirement (one already due runs at once). Each is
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
   * A read's result for `key`, in the mailbox: its value or unknown, and
   * the source's health. Nothing once its reader stopped: its source is no
   * longer watched, so it has no value to set.
   */
  const settle = async (
    key: string,
    running: () => boolean,
    result:
      | { outcome: 'read'; text: string }
      | { outcome: 'failed' | 'unavailable'; message?: string },
  ) => {
    if (!running()) {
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
          : "The tool is not one of the Familiar's read-only tools now.",
      )
    }
    await evaluateAll(
      new Map([
        [key, result.outcome === 'read' ? readValue(result.text) : undefined],
      ]),
    )
  }

  /**
   * Subscribes to a resource: the connection reads it once it's
   * subscribed and again on each change, and says when it's lost.
   */
  const startSubscription = (
    key: string,
    resource: { connection: string; uri: string },
  ): Reader => {
    let running = true
    setHealth(key, 'waiting')
    const unsubscribe = options.subscribe(resource, (read) => {
      void send(() => settle(key, () => running, read)).catch(() => {})
    })
    return {
      stop: () => {
        running = false
        unsubscribe()
      },
    }
  }

  const startPoller = (key: string, poll: Poll): Reader => {
    let cancel: (() => void) | undefined
    let running = true
    const read = async () => {
      const result = await options
        .read(poll)
        .catch((error: unknown): ToolRead => ({
          outcome: 'failed',
          ...(error instanceof Error && { message: error.message }),
        }))
      await send(() => settle(key, () => running, result)).catch(() => {})
      if (running) {
        cancel = options.setTimer(tick, POLL_EVERY_MS, { background: false })
      }
    }
    const tick = () => {
      const under = read()
      polling.add(under)
      void under.finally(() => polling.delete(under))
    }
    setHealth(key, 'waiting')
    void tick()
    return {
      stop: () => {
        running = false
        cancel?.()
      },
    }
  }

  /**
   * Readers are derived: one poller per Familiar and polled source its
   * monitors read, through its own access, so ten of its monitors on one
   * sensor make one call; and one subscription per resource any monitor
   * reads. Each starts when first wanted and stops, its value and health
   * dropped, once no monitor reads it.
   */
  const reconcileReaders = () => {
    const wanted = new Map<string, () => Reader>()
    for (const monitor of monitors) {
      for (const ref of Object.values(monitor.signals)) {
        const key = valueKey(monitor.familiar, ref)
        if ('tool' in ref) {
          wanted.set(key, () =>
            startPoller(key, {
              familiar: monitor.familiar,
              tool: ref.tool,
              args: ref.args,
            }),
          )
        } else if ('resource' in ref) {
          wanted.set(key, () =>
            startSubscription(key, {
              connection: ref.connection,
              uri: ref.resource,
            }),
          )
        }
      }
    }
    for (const [key, reader] of readers) {
      if (!wanted.has(key)) {
        reader.stop()
        readers.delete(key)
        values.delete(key)
        health.delete(key)
      }
    }
    for (const [key, start] of wanted) {
      if (!readers.has(key) && !stopped) {
        readers.set(key, start())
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
    /** Resolves once every message sent before it is done. */
    /**
     * Resolves once no poll is under way and every message sent so far is
     * done: what a replay waits for after moving its clock.
     */
    settled: async () => {
      do {
        await Promise.all(polling)
        // Stopped: nothing more will run.
        await send(async () => {}).catch(() => {})
      } while (polling.size > 0 && !stopped)
    },
    /**
     * The whole value `familiar` reads from `ref`'s source as the evaluator
     * holds it, before its path picks from it; undefined while unknown.
     */
    sourceValue: (familiar: FamiliarId, ref: SignalRef) =>
      values.get(valueKey(familiar, ref)),
    /** Each source's health, by value key. */
    health: () => Object.fromEntries(health),
    /** Monitors' states as last committed. */
    states: () => states,
    /** Stops for good: no timer, no readers, no more messages. */
    stop: () => {
      stopped = true
      cancelTimer?.()
      for (const reader of readers.values()) {
        reader.stop()
      }
      readers.clear()
    },
  }
}

export type Evaluator = ReturnType<typeof createEvaluator>
