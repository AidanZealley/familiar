import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineExtension,
  type Harness,
  type SetTimer,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import type { ImagesApi } from '../images/index.ts'
import type { McpResources } from '../mcp/manager.ts'
import type { SubscribableResource } from '../mcp/subscriptions.ts'
import type { Notify } from '../notify.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  readFamiliarDoc,
  watchFamiliarDoc,
  type FamiliarId,
} from '../workspace/familiars.ts'
import {
  createDeliveryTask,
  runsOver,
  startDelivery,
  type PostRoom,
} from './delivery.ts'
import { createEvaluator, type ResourceHealth } from './evaluator.ts'
import { createMonitorFactory } from './create.ts'
import { createWebhookApi, type WebhookApi } from './webhook-api.ts'
import type { createProactive } from './proactive.ts'
import {
  existingMonitor,
  Monitors,
  removeMonitor,
  removeReaders,
  readsThrough,
  seeLess,
  setProactivity,
  type AddedMonitor,
  type MonitorView,
  type MonitorsState,
  type NewMonitor,
  type Proactivity,
  type SeeLess,
  type Uses,
} from './monitors.ts'
import { createSetup, type SetupOptions } from './setup.ts'
import { MONITORS_NAMESPACE, monitorTools } from './tools.ts'

export type { WebhookView } from './webhook-api.ts'
export type { Condition } from './conditions.ts'
export { REPEAT_WITHIN_MS, type ResourceHealth } from './evaluator.ts'
export {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  TAGS,
  type AddedMonitor,
  type Monitor,
  type MonitorAction,
  type MonitorsState,
  type MonitorProblem,
  type MonitorState,
  type MonitorView,
  type NewMonitor,
  type Occurrence,
  type Proactivity,
  type RemovedMonitor,
  type SeeLess,
  type Tag,
  type Trigger,
} from './monitors.ts'
export { createProactive, MAX_PROACTIVE_CALLS } from './proactive.ts'
export { FOLLOW_UP_AFTER_MS } from './delivery.ts'
export {
  WebhookError,
  type LatestValue,
  type Received,
  type SignalRef,
  type Webhook,
  type WebhookMessage,
} from './webhooks.ts'

/** One Familiar's monitors. */
export type MonitorsApi = {
  list(): Promise<MonitorView[]>
  /**
   * Adds a monitor, saying how it stands against current values. Throws a
   * MonitorError with every problem, changing nothing, for a monitor the
   * rules refuse: its own fields, an action that doesn't fit its tool, a
   * picture that isn't one of this Familiar's read-only tools, a webhook or
   * resource it can't read, a path that picks nothing in a known value, a
   * thing another Familiar already watches for one of its people, or any
   * monitor on a host that can't run them (one with `onWake`). Posts
   * nothing: whoever creates it says so.
   */
  create(monitor: NewMonitor): Promise<AddedMonitor>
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

export type WorkspaceMonitorsApi = WebhookApi & {
  /** Each resource monitors read and how it's doing, by source key. */
  health(): Record<string, ResourceHealth>
  /**
   * Resolves once the evaluator has done everything it was given: for
   * hosts and evals that replay timelines.
   */
  settled(): Promise<void>
}

/**
 * Monitors: states and events that Familiars keep an eye on for people,
 * each occurrence delivered as a notice in a room. One evaluator
 * per workspace runs them; install `extension` before the Harness resumes,
 * and call `start` once every Familiar is open.
 */
export function createMonitors(
  harness: Harness,
  options: {
    tools: ToolRunsApi
    images: ImagesApi
    /** Posts notices and set-up lines to rooms (see rooms' `postMonitor`). */
    post: PostRoom
    notify: Notify | undefined
    /**
     * Whether this process stays up to run the evaluator. False on hosts
     * that pass `onWake`: monitors can't be created there, and Familiars
     * get no tools for them.
     */
    live: boolean
    /** Whether a Familiar uses a connection, read in the commit that asks. */
    uses: Uses
    /**
     * MCP resources: subscribed to while monitors read them, read once for
     * a dry run, and the ones a Familiar's connections offer.
     */
    resources: Pick<McpResources, 'subscribe' | 'read'> & {
      offered(
        familiar: FamiliarId,
      ): Promise<(SubscribableResource & { connection: string })[]>
    }
    /** What a Familiar's memory, and so its judgement turns, runs on. */
    memoryOf: SetupOptions['memoryOf']
    /** The models automatic monitors' suggestion calls run on. */
    models: SetupOptions['models']
    proactive: ReturnType<typeof createProactive>
    timeZone: string
    now: () => number
    setTimer: SetTimer
    /** As the evaluator's (see evaluator.ts). */
    onStored?: (webhook?: string) => void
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
    judge: options.proactive.judge,
    memoryOf: options.memoryOf,
    // Declared below; only called once a notice has gone out.
    ended: () => void evaluator.refresh().catch(() => {}),
  })
  const evaluator = createEvaluator(harness, {
    subscribe: options.resources.subscribe,
    now,
    setTimer: options.setTimer,
    // One delivery per occurrence, started with its firing or not at all.
    onFire: (tx, monitor, occurrence) =>
      startDelivery(tx, delivery, monitor, { occurrence }),
    onSilent: async (tx, { connection, since, monitors }) => {
      await startDelivery(tx, delivery, monitors[0]!, {
        silent: since,
        connection,
        monitors: monitors.map(({ id }) => id),
      })
    },
    onOver: runsOver,
    onStored: options.onStored,
    report: options.report,
  })
  void harness.closed.then(evaluator.stop)

  const { api, readableWebhooks, latestOf } = createWebhookApi(
    harness,
    evaluator,
  )
  const create = createMonitorFactory(harness, evaluator, options)

  const list = async (familiar: FamiliarId): Promise<MonitorView[]> => {
    const doc = await readFamiliarDoc(harness, Monitors, familiar, context)
    const states = evaluator.states()
    return Object.values(doc?.monitors ?? {}).map((monitor) => ({
      ...monitor,
      ...(states[monitor.id] && { state: states[monitor.id] }),
    }))
  }

  const remove = async (
    familiar: FamiliarId,
    id: string,
    missing: 'ignore' | 'error',
  ) => {
    await evaluator.change(async (tx) =>
      removeMonitor(await familiarDoc(tx, Monitors, familiar), id, missing),
    )
  }

  // Through the evaluator, as silence is told of only for follow-up.
  const stepDown = (familiar: FamiliarId, id: string) =>
    evaluator.change(async (tx) =>
      seeLess(existingMonitor(await familiarDoc(tx, Monitors, familiar), id)),
    )

  const setup = createSetup(harness, {
    models: options.models,
    tools,
    memoryOf: options.memoryOf,
    allowance: options.proactive.allowance,
    webhooks: readableWebhooks,
    resources: options.resources.offered,
    create,
    timeZone: options.timeZone,
    now,
    context,
  })

  return {
    api: {
      ...api,
      health: evaluator.health,
      settled: evaluator.settled,
    } satisfies WorkspaceMonitorsApi,
    latestOf,
    readableWebhooks,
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
            create,
            list,
            remove: (familiar, id) => remove(familiar, id, 'ignore'),
            seeLess: stepDown,
            evaluator,
            webhooks: readableWebhooks,
            resources: options.resources.offered,
          })
        : [],
    }),
    /** Starts the evaluator from what's stored: a reconcile, not a replay. */
    start: evaluator.start,
    /**
     * Commits `commit` through the evaluator, as every change to what it
     * watches must be, such as removing a Familiar.
     */
    change: evaluator.change,
    removeReaders,
    countReaders: (source: { connection: string } | { updates: string }) =>
      evaluator.monitors().filter((monitor) => readsThrough(monitor, source))
        .length,
    /** `familiar`'s monitors. */
    open: async (familiar: FamiliarId): Promise<MonitorsApi> => {
      // Others' creates read it in their duplicate condition check.
      await harness.commit(async (tx) => {
        await familiarDoc(tx, Monitors, familiar)
      }, context)
      return {
        list: () => list(familiar),
        // A host creates only when a person asks, so a stop never refuses it.
        create: (monitor) => create(familiar, monitor, 'asked'),
        remove: (id) => remove(familiar, id, 'error'),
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
