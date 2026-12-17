import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineExtension,
  type Harness,
  type SetTimer,
  type Tx,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import type { ModelChoice } from '../conversation/models.ts'
import type { ImagesApi } from '../images/index.ts'
import { mcpServerOfTool } from '../mcp/connection.ts'
import type { McpResources } from '../mcp/manager.ts'
import type { SubscribableResource } from '../mcp/subscriptions.ts'
import type { Notify } from '../notify.ts'
import { argsProblem, type ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  Familiars,
  readFamiliarDoc,
  watchFamiliarDoc,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import { evaluate, pick } from './conditions.ts'
import {
  createDeliveryTask,
  noticeRequest,
  startDelivery,
  type PostNotice,
} from './delivery.ts'
import { createEvaluator, readValue, type SourceHealth } from './evaluator.ts'
import {
  addMonitor,
  existingMonitor,
  MonitorError,
  monitorProblems,
  Monitors,
  removeMonitor,
  removeReaders,
  seeLess,
  setProactivity,
  type Monitor,
  type MonitorAction,
  type MonitorProblem,
  type MonitorsState,
  type Proactivity,
  type Reads,
  type SeeLess,
  type Uses,
  type MonitorState,
  type NewMonitor,
  type MadeBy,
} from './monitors.ts'
import type { NoticeInput } from './proactive.ts'
import {
  addSource,
  PushedValues,
  signalKey,
  sourceKey,
  valueKey,
  SourceError,
  existingSource,
  granted,
  Sources,
  type SignalRef,
  type SourcesState,
  type WebhookSource,
} from './sources.ts'
import { createSetup, type SetupOptions } from './setup.ts'
import { MONITORS_NAMESPACE, monitorTools } from './tools.ts'

export type { Condition } from './conditions.ts'
export type { SourceHealth } from './evaluator.ts'
export {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  type MonitorProblem,
  TAGS,
  type Monitor,
  type MonitorAction,
  type MonitorsState,
  type MonitorState,
  type NewMonitor,
  type Occurrence,
  type Proactivity,
  type RemovedMonitor,
  type SeeLess,
  type Tag,
} from './monitors.ts'
export { SILENT_AFTER_MS } from './evaluator.ts'
export {
  createProactive,
  MAX_PROACTIVE_CALLS,
  type Proactive,
  type Triage,
} from './proactive.ts'
export { FOLLOW_UP_AFTER_MS } from './delivery.ts'
export { SourceError, type SignalRef, type WebhookSource } from './sources.ts'
export type { PostNotice } from './delivery.ts'
export type { Reads } from './monitors.ts'

/** A monitor with where it is now; no `state` is inactive. */
export type MonitorView = Monitor & { state?: MonitorState }

/**
 * A new monitor's signals against their current values, so a broken one
 * shows when it's written. Null is a null value or an unknown one: no value
 * yet, a connection down or a failed read; a path that picks nothing in a
 * value is refused.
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
   * MonitorError with every problem, changing nothing, for a monitor the
   * rules refuse: its own fields, an action that doesn't fit its tool, a
   * polled signal or picture that isn't one of this Familiar's read-only
   * tools, a source it can't read, a path that picks nothing in a source
   * with a value, a signal another Familiar already watches for one of its
   * people, or any monitor on a host that can't run them (one with
   * `onWake`).
   */
  create(monitor: NewMonitor): Promise<{ monitor: Monitor; dryRun: DryRun }>
  /** Removes it, leaving a record. Throws a MonitorError if there's none. */
  remove(id: string): Promise<void>
  /**
   * One step down in proactivity (follow-up → notify → quiet), returning
   * the level it was for undo; at quiet it changes nothing and says to ask
   * whether to stop watching. What a notice's See less and a Familiar's
   * tool both call. Throws a MonitorError if there's no such monitor.
   */
  seeLess(id: string): Promise<SeeLess>
  /** Sets its proactivity, such as undoing See less. Throws as `seeLess`. */
  setProactivity(id: string, proactivity: Proactivity): Promise<void>
  /** Its monitors whole, then as each commit's changes: for clients. */
  watch(): Promise<WatchHandle<Readonly<MonitorsState> | null>>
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
  /**
   * Resolves once no poll is under way and the evaluator has done
   * everything it was given: for hosts and evals that replay timelines.
   */
  settled(): Promise<void>
}

/**
 * Monitors: conditions over signals that Familiars keep an eye on for
 * people, each occurrence delivered as a notice in a room. One evaluator
 * per workspace runs them; install `extension` before the Harness resumes,
 * and call `start` once every Familiar is open.
 */
export function createMonitors(
  harness: Harness,
  options: {
    tools: ToolRunsApi
    images: ImagesApi
    /** Posts notices to rooms (see rooms' `postNotice`). */
    post: PostNotice
    notify: Notify | undefined
    /**
     * Whether this process stays up to run the evaluator. False on hosts
     * that pass `onWake`: monitors can't be created there, and Familiars
     * get no tools for them.
     */
    live: boolean
    /** Whether a Familiar uses a connection, read in the commit that asks. */
    uses: Uses
    /** Whether a connection runs on this machine or its network, read in the commit that asks. */
    local: (tx: Tx, connection: string) => Promise<boolean>
    /**
     * MCP resources: subscribed to while monitors read them, read once for
     * a dry run, and the ones a Familiar's connections offer.
     */
    resources: Pick<McpResources, 'subscribe' | 'read'> & {
      offered(
        familiar: FamiliarId,
      ): Promise<(SubscribableResource & { connection: string })[]>
    }
    /**
     * A firing's words from proactive calls (see `createProactive`);
     * undefined sends it as written.
     */
    triage: (input: NoticeInput) => Promise<string | undefined>
    /** What a Familiar's memory, and so its judgement turns, runs on. */
    memoryOf: (tx: Tx, record: FamiliarRecord) => Promise<ModelChoice>
    /** The models automatic monitors' suggestion calls run on. */
    models: SetupOptions['models']
    /** The MCP connections a Familiar uses, as of `tx`: what it can watch through. */
    connections: (tx: Tx, familiar: FamiliarId) => Promise<string[]>
    /** Admits one proactive call under the month's cap (see `createProactive`). */
    admit: () => Promise<boolean>
    timeZone: string
    now: () => number
    setTimer?: SetTimer
    report: (error: unknown) => void
  },
) {
  const context = BACKGROUND_CONTEXT
  const { now, tools } = options
  const delivery = createDeliveryTask({
    post: options.post,
    notify: options.notify,
    tools,
    images: options.images,
    now,
    triage: options.triage,
    memoryOf: options.memoryOf,
    // Declared below; only called once a notice has gone out.
    ended: () => void evaluator.refresh().catch(() => {}),
  })
  const evaluator = createEvaluator(harness, {
    read: tools.read,
    subscribe: options.resources.subscribe,
    now,
    setTimer:
      options.setTimer ??
      ((fire, delay) => {
        const timer = setTimeout(fire, delay)
        return () => clearTimeout(timer)
      }),
    // One delivery per occurrence, started with its firing or not at all.
    onFire: async (tx, monitor, occurrence) => {
      await startDelivery(tx, delivery, monitor, { occurrence })
    },
    onSilent: async (tx, monitor, since) => {
      await startDelivery(tx, delivery, monitor, { silent: since })
    },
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
      familiars.some((familiar) => !Object.hasOwn(registry, familiar))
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
          const { familiars } = existingSource(state, id)
          delete state.sources[id]
          await tx.retireDoc(PushedValues, id)
          await removeReaders(tx, { source: id }, familiars)
        }),
      grant: (id, familiars) =>
        changeSources(async (state, tx) => {
          const source = existingSource(state, id)
          await checkFamiliars(tx, familiars)
          const lost = source.familiars.filter(
            (familiar) => !familiars.includes(familiar),
          )
          source.familiars = [...new Set(familiars)]
          await removeReaders(tx, { source: id }, lost)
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
    settled: evaluator.settled,
  }

  /**
   * `monitor`'s actions, each marked `destructive` as its tool says
   * (settled now, never read again), and the problems of those that don't
   * fit a tool its Familiar has now.
   */
  const checkActions = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const actions = monitor.actions ?? []
    const problems: MonitorProblem[] = []
    if (actions.length === 0) {
      return { actions: [] as MonitorAction[], problems }
    }
    const available = await tools.list(familiar)
    const checked = actions.map(({ destructive: _, ...action }, index) => {
      const tool = available.find(({ name }) => name === action.tool)
      if (!tool) {
        problems.push({
          code: 'unknown_tool',
          path: `actions[${index}].tool`,
          message: `${action.tool} is not one of this Familiar's tools.`,
        })
        return action
      }
      const problem = argsProblem(tool, action.args)
      if (problem) {
        problems.push({
          code: 'args',
          path: `actions[${index}].args`,
          message: problem,
        })
      }
      return tool.annotations?.destructiveHint === true
        ? { ...action, destructive: true as const }
        : action
    })
    return { actions: checked, problems }
  }

  /**
   * Reads each polled source and resource `monitor` names once, by source
   * key, and its picture: the values its paths are checked against and its
   * dry run shows. A connection that is down is unknown, as a failed read
   * is, and still makes a monitor: whether the Familiar may use it is
   * checked in the commit, and the evaluator only ever reads read-only
   * tools. A tool or resource refused while its connection is up (not
   * read-only, set to ask first, args that don't fit, a resource that
   * can't be subscribed to) is a problem. A resource is read only through
   * a connection its Familiar uses, checked before anything is sent.
   */
  const readOnce = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const read = new Map<string, JsonValue | undefined>()
    const problems: MonitorProblem[] = []
    const refs: [string, SignalRef][] = [
      ...Object.entries(monitor.signals).map(
        ([name, ref]): [string, SignalRef] => [`signals.${name}`, ref],
      ),
      ...(monitor.picture
        ? [['picture', { ...monitor.picture, path: '' }] as [string, SignalRef]]
        : []),
    ]
    // Whether any of the Familiar's tools come from `server` now: none
    // means its connection is down, or not one it uses.
    let available: string[] | undefined
    const offers = async (server: string | undefined) => {
      available ??= (await tools.list(familiar)).map(({ name }) => name)
      return available.some((name) => mcpServerOfTool(name) === server)
    }
    for (const [at, ref] of refs) {
      const key = sourceKey(ref)
      if ('source' in ref || read.has(key)) {
        continue
      }
      if ('tool' in ref) {
        const result = await tools.read({
          familiar,
          tool: ref.tool,
          args: ref.args,
        })
        if (
          result.outcome === 'unavailable' &&
          (await offers(mcpServerOfTool(ref.tool)))
        ) {
          problems.push({
            code: 'access',
            path: `${at}.tool`,
            message: `${ref.tool} can't be read: it must be one of this Familiar's read-only tools, not set to ask first, and its args must fit.`,
          })
        }
        read.set(
          key,
          result.outcome === 'read' ? readValue(result.text) : undefined,
        )
        continue
      }
      // Not a connection it uses: the commit says so, and nothing is sent.
      if (
        !(await harness.commit(
          (tx) => options.uses(tx, familiar, ref.connection),
          context,
        ))
      ) {
        continue
      }
      const result = await options.resources.read({
        connection: ref.connection,
        uri: ref.resource,
      })
      if (result.outcome === 'unavailable') {
        problems.push({
          code: 'access',
          path: `${at}.resource`,
          message: `${ref.resource} can't be subscribed to: ${ref.connection} must let clients subscribe to its resources.`,
        })
      }
      read.set(
        key,
        result.outcome === 'read' ? readValue(result.text) : undefined,
      )
    }
    return { read, problems }
  }

  /**
   * Adds `monitor` for `familiar` and dry-runs it, posting `announce` as
   * its announcement in its room in the same commit, if given. Refuses it
   * with every problem found, before anything is committed or announced:
   * its own fields first, then what depends on the workspace, including a
   * path that picks nothing in a source with a value.
   */
  const create = async (
    familiar: FamiliarId,
    monitor: NewMonitor,
    announce?: string,
    /** Who made it, and for a step its ID (see `addMonitor`). */
    { by = 'chat', id }: { by?: MadeBy; id?: string } = {},
  ): Promise<{ monitor: Monitor; dryRun: DryRun }> => {
    if (!options.live) {
      throw new MonitorError("This host can't run monitors.")
    }
    const problems = monitorProblems(monitor)
    // Every new monitor is announced, when it's made in chat.
    if (announce !== undefined && !announce.trim()) {
      problems.push({
        code: 'shape',
        path: 'announce',
        message: 'Say in one line what you will keep an eye on.',
      })
    }
    if (problems.length) {
      throw new MonitorError(problems)
    }
    const { actions, problems: unfit } = await checkActions(familiar, monitor)
    const { read, problems: unread } = await readOnce(familiar, monitor)
    // In the mailbox, so the evaluator's values are the ones it commits with.
    return evaluator.change(
      async (tx) => {
        const sourceValue = (ref: SignalRef) =>
          'source' in ref
            ? evaluator.sourceValue(familiar, ref)
            : read.get(sourceKey(ref))
        const added = await addMonitor(
          tx,
          familiar,
          { ...monitor, actions },
          now(),
          {
            uses: options.uses,
            read: sourceValue,
            found: [...unfit, ...unread],
            local: options.local,
            by,
            ...(id !== undefined && { id }),
          },
        )
        const valueOf = (name: string) => {
          const ref = added.signals[name]!
          return pick(sourceValue(ref), ref.path)
        }
        const when = evaluate(added.when, valueOf, new Set())
        const dryRun: DryRun = {
          values: Object.fromEntries(
            Object.keys(added.signals).map((name) => [
              name,
              valueOf(name) ?? null,
            ]),
          ),
          when: when ?? null,
        }
        if (announce !== undefined) {
          await options.post(
            tx,
            added.room,
            {
              familiar,
              monitor: added.id,
              title: added.notice.title,
              text: announce.trim(),
              values: dryRun.values,
              actions: [],
              at: now(),
            },
            noticeRequest(added.id),
          )
        }
        return { monitor: added, dryRun }
      },
      // Unasked and already true: the person knows; tell them of the next time.
      ({ monitor: added, dryRun }) =>
        by === 'step' && dryRun.when === true
          ? [{ id: added.id, values: dryRun.values }]
          : [],
    )
  }

  const list = async (familiar: FamiliarId): Promise<MonitorView[]> => {
    const doc = await readFamiliarDoc(harness, Monitors, familiar, context)
    const states = evaluator.states()
    return Object.values(doc?.monitors ?? {}).map((monitor) => ({
      ...monitor,
      ...(states[monitor.id] && { state: states[monitor.id] }),
    }))
  }

  const remove = async (familiar: FamiliarId, id: string) => {
    await evaluator.change(async (tx) =>
      removeMonitor(await familiarDoc(tx, Monitors, familiar), id, now()),
    )
  }

  // Through the evaluator, as silence is told of only for follow-up.
  const stepDown = (familiar: FamiliarId, id: string) =>
    evaluator.change(async (tx) =>
      seeLess(existingMonitor(await familiarDoc(tx, Monitors, familiar), id)),
    )

  /** The webhook sources `familiar` may read, with their latest values. */
  const readableSources = async (familiar: FamiliarId) => {
    const state = await harness.snapshot(Sources, context)
    const readable = Object.values(state?.sources ?? {}).filter(({ id }) =>
      granted(state!, id, familiar),
    )
    return Promise.all(
      readable.map(async ({ id, name }) => {
        const { value } =
          (await harness.snapshot(PushedValues, id, context)) ?? {}
        return { id, name, ...(value !== undefined && { value }) }
      }),
    )
  }

  const setup = createSetup(harness, {
    models: options.models,
    tools,
    connections: options.connections,
    memoryOf: options.memoryOf,
    admit: options.admit,
    sources: readableSources,
    resources: options.resources.offered,
    // Never asked for: checked against what it watches and was stopped.
    create: (familiar, monitor, announce, id) =>
      create(familiar, monitor, announce, { by: 'step', id }),
    timeZone: options.timeZone,
    now,
    context,
  })

  return {
    api,
    /** The set-up step's extension: install it, but select it only in `watching` conversations. */
    setupExtension: setup.extension,
    extension: defineExtension({
      name: 'familiar.monitors',
      tasks: [delivery, ...setup.tasks],
      // Automatic monitors need the evaluator too.
      hooks: options.live ? setup.hooks : [],
      ...(options.live && { namespace: MONITORS_NAMESPACE }),
      // The evaluator needs a process that stays up.
      tools: options.live
        ? monitorTools({
            create: (familiar, monitor, announce, by) =>
              create(familiar, monitor, announce, { by }),
            list,
            remove,
            seeLess: stepDown,
            context: async (familiar) => {
              const health = evaluator.health()
              const signals = new Map<
                string,
                {
                  key: string
                  names: string[]
                  value?: JsonValue
                  health?: SourceHealth['status']
                }
              >()
              for (const monitor of await list(familiar)) {
                for (const [name, ref] of Object.entries(monitor.signals)) {
                  const key = signalKey(ref)
                  const value = pick(
                    evaluator.sourceValue(familiar, ref),
                    ref.path,
                  )
                  const signal = signals.get(key) ?? {
                    key,
                    names: [],
                    ...(value !== undefined && { value }),
                    ...(health[valueKey(familiar, ref)] && {
                      health: health[valueKey(familiar, ref)]!.status,
                    }),
                  }
                  if (!signal.names.includes(name)) {
                    signal.names.push(name)
                  }
                  signals.set(key, signal)
                }
              }
              return [...signals.values()]
            },
            sources: readableSources,
            resources: options.resources.offered,
          })
        : [],
    }),
    /** Starts the evaluator from what's stored: a reconcile, not a replay. */
    start: () => evaluator.start(),
    /**
     * Commits `commit` through the evaluator, as every change to what it
     * watches must be, such as removing a Familiar.
     */
    change: evaluator.change,
    /**
     * Removes, with records, the monitors of `familiars` that read through
     * what they're losing, in the commit `tx`, which must be one of
     * `change`'s: a connection removed, or no longer theirs.
     */
    removeReaders: (tx: Tx, reads: Reads, familiars: readonly FamiliarId[]) =>
      removeReaders(tx, reads, familiars),
    /** `familiar`'s monitors. */
    open: async (familiar: FamiliarId): Promise<MonitorsApi> => {
      // Others' creates read it in their one-per-signal check.
      await harness.commit(async (tx) => {
        await familiarDoc(tx, Monitors, familiar)
      }, context)
      return {
        list: () => list(familiar),
        // A host creates only when a person asks, so a stop never refuses it.
        create: (monitor) =>
          create(familiar, monitor, undefined, { by: 'asked' }),
        remove: (id) => remove(familiar, id),
        seeLess: (id) => stepDown(familiar, id),
        setProactivity: (id, proactivity) =>
          evaluator.change(async (tx) =>
            setProactivity(
              existingMonitor(await familiarDoc(tx, Monitors, familiar), id),
              proactivity,
            ),
          ),
        watch: async () =>
          (await watchFamiliarDoc(harness, Monitors, familiar, context))!,
      }
    },
  }
}
