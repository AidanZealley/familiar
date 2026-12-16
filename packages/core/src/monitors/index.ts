import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness, SetTimer, Tx } from '@earendil-works/pi-durable'
import { argsProblem, type ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  Familiars,
  readFamiliarDoc,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { evaluate, pick } from './conditions.ts'
import { createEvaluator, readValue, type SourceHealth } from './evaluator.ts'
import {
  addMonitor,
  MonitorError,
  monitorProblem,
  Monitors,
  removeMonitor,
  removeReaders,
  type Monitor,
  type MonitorState,
  type NewMonitor,
  type Occurrence,
} from './monitors.ts'
import {
  addSource,
  PushedValues,
  sourceKey,
  SourceError,
  sourceOf,
  Sources,
  type SourcesState,
  type WebhookSource,
} from './sources.ts'

export type { Condition } from './conditions.ts'
export type { SourceHealth } from './evaluator.ts'
export {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  TAGS,
  type Monitor,
  type MonitorAction,
  type MonitorState,
  type NewMonitor,
  type Occurrence,
  type Proactivity,
  type RemovedMonitor,
  type Tag,
} from './monitors.ts'
export { SourceError, type SignalRef, type WebhookSource } from './sources.ts'

/** A monitor with where it is now; no `state` is inactive. */
export type MonitorView = Monitor & { state?: MonitorState }

/**
 * A new monitor's signals against their current values, so a broken one
 * shows when it's written. Null is unknown: no value yet, a failed read, or
 * a path that picks nothing.
 */
export type DryRun = {
  values: Record<string, JsonValue>
  /** Whether `when` holds now; null while a signal it reads is unknown. */
  when: boolean | null
}

/** One Familiar's monitors. */
export type MonitorsApi = {
  list(): Promise<MonitorView[]>
  /**
   * Adds a monitor and dry-runs it against current values. Throws a
   * MonitorError, changing nothing, for a monitor the rules refuse: its own
   * fields, an action that doesn't fit its tool, a polled signal that isn't
   * one of this Familiar's read-only tools, a source it can't read, or a
   * signal another Familiar already watches for one of its people.
   */
  create(monitor: NewMonitor): Promise<{ monitor: Monitor; dryRun: DryRun }>
  /** Removes it, leaving a record. Throws a MonitorError if there's none. */
  remove(id: string): Promise<void>
}

/** The workspace's sources, and the way in for webhooks. */
export type WorkspaceMonitorsApi = {
  sources: {
    list(): Promise<(WebhookSource & { health: SourceHealth })[]>
    /** Throws a SourceError for a bad name or a Familiar the workspace hasn't. */
    add(source: {
      name: string
      familiars?: FamiliarId[]
    }): Promise<WebhookSource>
    /** Throws a SourceError, changing nothing, when there's no such source. */
    remove(id: string): Promise<void>
    /** Replaces which Familiars may read it. Throws as `add` and `remove`. */
    grant(id: string, familiars: FamiliarId[]): Promise<void>
  }
  /** Every source in use and how it's doing, by source key. */
  health(): Record<string, SourceHealth>
  /**
   * A webhook's value for the source with `token`, stored if it changed and
   * evaluated before this resolves. False when no source has that token.
   */
  push(token: string, value: JsonValue): Promise<boolean>
}

/**
 * Monitors: conditions over signals that Familiars keep an eye on for
 * people. One evaluator per workspace runs them; call `start` once every
 * Familiar is open, and `reconcile` after removing a Familiar.
 */
export function createMonitors(
  harness: Harness,
  options: {
    tools: ToolRunsApi
    now: () => number
    setTimer?: SetTimer
    /** Where 2b's delivery attaches: in the commit that stores a firing. */
    onFire?: (tx: Tx, monitor: Monitor, occurrence: Occurrence) => Promise<void>
    report: (error: unknown) => void
  },
) {
  const context = BACKGROUND_CONTEXT
  const { now, tools } = options
  const evaluator = createEvaluator(harness, {
    read: tools.read,
    now,
    setTimer:
      options.setTimer ??
      ((fire, delay) => {
        const timer = setTimeout(fire, delay)
        return () => clearTimeout(timer)
      }),
    ...(options.onFire && { onFire: options.onFire }),
    report: options.report,
  })
  void harness.closed.then(() => evaluator.stop())

  /** Changes the sources through the evaluator, their copy's one writer. */
  const changeSources = <T>(
    change: (state: SourcesState, tx: Tx) => T | Promise<T>,
  ) => evaluator.change(async (tx) => change(await tx.doc(Sources), tx))

  const checkFamiliars = async (tx: Tx, familiars: FamiliarId[]) => {
    const registry = (await tx.doc(Familiars)).familiars
    if (
      !Array.isArray(familiars) ||
      familiars.some((familiar) => !registry[familiar])
    ) {
      throw new SourceError('Grant it to Familiars this workspace has.')
    }
  }

  const api: WorkspaceMonitorsApi = {
    sources: {
      list: async () => {
        const health = evaluator.health()
        return Object.values(
          (await harness.snapshot(Sources, context))?.sources ?? {},
        ).map((source) => ({
          ...source,
          health: health[`webhook ${source.id}`] ?? {
            status: 'waiting',
            since: source.created,
          },
        }))
      },
      add: ({ name, familiars = [] }) =>
        changeSources(async (state, tx) => {
          await checkFamiliars(tx, familiars)
          return addSource(state, name, familiars, now())
        }),
      // Losing a source removes the monitors that read it.
      remove: (id) =>
        changeSources(async (state, tx) => {
          const { familiars } = sourceOf(state, id)
          delete state.sources[id]
          await tx.retireDoc(PushedValues, id)
          await removeReaders(tx, id, familiars, now())
        }),
      grant: (id, familiars) =>
        changeSources(async (state, tx) => {
          const source = sourceOf(state, id)
          await checkFamiliars(tx, familiars)
          const lost = source.familiars.filter(
            (familiar) => !familiars.includes(familiar),
          )
          source.familiars = [...new Set(familiars)]
          await removeReaders(tx, id, lost, now())
        }),
    },
    health: evaluator.health,
    push: async (token, value) => {
      const sources = (await harness.snapshot(Sources, context))?.sources ?? {}
      const source = Object.values(sources).find(
        (source) => source.token === token,
      )
      if (!source) {
        return false
      }
      await evaluator.push(source.id, value)
      return true
    },
  }

  /** Whether `monitor`'s actions fit tools its Familiar has now. */
  const checkActions = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const actions = monitor.actions ?? []
    if (actions.length === 0) {
      return
    }
    const available = await tools.list(familiar)
    for (const action of actions) {
      const tool = available.find(({ name }) => name === action.tool)
      if (!tool) {
        throw new MonitorError(
          `${action.tool} is not one of this Familiar's tools.`,
        )
      }
      const problem = argsProblem(tool, action.args)
      if (problem) {
        throw new MonitorError(`${action.label}: ${problem}`)
      }
    }
  }

  /**
   * Reads each polled source `monitor` names once, by source key, refusing
   * any its Familiar can't read: the dry run's values, and the proof that
   * pollers will only call read-only tools.
   */
  const readPolled = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const read = new Map<string, JsonValue | undefined>()
    for (const ref of Object.values(monitor.signals)) {
      const key = sourceKey(ref)
      if (!('tool' in ref) || read.has(key)) {
        continue
      }
      const result = await tools.read({
        familiar,
        tool: ref.tool,
        args: ref.args,
      })
      if (result.outcome === 'unavailable') {
        throw new MonitorError(
          `${ref.tool} can't be polled: it must be one of this Familiar's read-only tools, not set to ask first, and its args must fit.`,
        )
      }
      read.set(
        key,
        result.outcome === 'read' ? readValue(result.text) : undefined,
      )
    }
    return read
  }

  return {
    api,
    /** Starts the evaluator from what's stored: a reconcile, not a replay. */
    start: () => evaluator.start(),
    /**
     * Commits `commit` through the evaluator, as every change to what it
     * watches must be, such as removing a Familiar.
     */
    change: evaluator.change,
    /** `familiar`'s monitors. */
    open: async (familiar: FamiliarId): Promise<MonitorsApi> => {
      // Others' creates read it in their one-per-signal check.
      await harness.commit(async (tx) => {
        await familiarDoc(tx, Monitors, familiar)
      }, context)
      return {
        list: async () => {
          const doc = await readFamiliarDoc(
            harness,
            Monitors,
            familiar,
            context,
          )
          const states = evaluator.states()
          return Object.values(doc?.monitors ?? {}).map((monitor) => ({
            ...monitor,
            ...(states[monitor.id] && { state: states[monitor.id] }),
          }))
        },
        create: async (monitor) => {
          const problem = monitorProblem(monitor)
          if (problem) {
            throw new MonitorError(problem)
          }
          await checkActions(familiar, monitor)
          const polled = await readPolled(familiar, monitor)
          const added = await evaluator.change((tx) =>
            addMonitor(tx, familiar, monitor, now()),
          )
          const valueOf = (name: string) => {
            const ref = added.signals[name]!
            return 'tool' in ref
              ? pick(polled.get(sourceKey(ref)), ref.path)
              : evaluator.valueOf(added, ref)
          }
          const when = evaluate(added.when, valueOf, new Set())
          return {
            monitor: added,
            dryRun: {
              values: Object.fromEntries(
                Object.keys(added.signals).map((name) => [
                  name,
                  valueOf(name) ?? null,
                ]),
              ),
              when: when ?? null,
            },
          }
        },
        remove: async (id) => {
          await evaluator.change(async (tx) =>
            removeMonitor(await familiarDoc(tx, Monitors, familiar), id, now()),
          )
        },
      }
    },
  }
}
