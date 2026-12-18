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
import { WATCHING_KIND } from '../rooms/log.ts'
import { argsProblem, type ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  Familiars,
  readFamiliarDoc,
  watchFamiliarDoc,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import { createDeliveryTask, startDelivery, type PostRoom } from './delivery.ts'
import { createEvaluator, readValue, type ResourceHealth } from './evaluator.ts'
import {
  addMonitor,
  existingMonitor,
  MonitorError,
  monitorProblems,
  Monitors,
  readsThrough,
  removeMonitor,
  removeReaders,
  seeLess,
  setProactivity,
  type AddedMonitor,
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
  addWebhook,
  existingWebhook,
  newestOf,
  signalKey,
  sourceKey,
  useWebhook,
  usesWebhook,
  WebhookError,
  Webhooks,
  WebhookValues,
  type LatestValue,
  type Received,
  type Webhook,
  type WebhookMessage,
} from './webhooks.ts'
import { createSetup, type SetupOptions } from './setup.ts'
import {
  MONITORS_NAMESPACE,
  monitorTools,
  type ContextSignal,
  type ReadableWebhook,
} from './tools.ts'

export type { Condition } from './conditions.ts'
export type { ResourceHealth } from './evaluator.ts'
export {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  type MonitorProblem,
  TAGS,
  type AddedMonitor,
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
  type Trigger,
} from './monitors.ts'
export { REPEAT_WITHIN_MS, SILENT_AFTER_MS } from './evaluator.ts'
export {
  createProactive,
  MAX_PROACTIVE_CALLS,
  type Proactive,
  type Triage,
} from './proactive.ts'
export { FOLLOW_UP_AFTER_MS } from './delivery.ts'
export {
  WebhookError,
  type LatestValue,
  type Received,
  type SignalRef,
  type Webhook,
  type WebhookMessage,
} from './webhooks.ts'
export type { Reads } from './monitors.ts'

/** A monitor with where it is now; no `state` is inactive. */
export type MonitorView = Monitor & { state?: MonitorState }

/** A webhook as its settings list it. */
export type WebhookView = Webhook & {
  /** When its last message came; absent before the first. */
  last?: number
  /** How many monitors read it, and so end with it. */
  monitors: number
}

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

/** The workspace's webhooks, and the way in for their messages. */
export type WorkspaceMonitorsApi = {
  webhooks: {
    list(): Promise<WebhookView[]>
    /**
     * Adds one, switched off for every Familiar. Throws a WebhookError for
     * a bad name.
     */
    add(webhook: { name: string }): Promise<Webhook>
    /**
     * Removes it, ending the monitors that read it. Throws a WebhookError,
     * changing nothing, when there's no such webhook.
     */
    remove(id: string): Promise<void>
    /**
     * Switches it on or off for `familiar` alone; off ends the Familiar's
     * monitors that read it. Throws as `remove`.
     */
    use(id: string, familiar: FamiliarId, on: boolean): Promise<void>
    /** Its latest value about each subject, newest first. Throws as `remove`. */
    values(id: string): Promise<LatestValue[]>
  }
  /**
   * A message to the webhook with `token`: stored and evaluated, in one
   * commit, before this resolves to `stored`. `unknown` when no webhook has
   * that token; `full` when it would be one subject too many.
   */
  receive(token: string, message: WebhookMessage): Promise<Received>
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
    /**
     * A firing's words from proactive calls (see `createProactive`);
     * undefined sends it as written.
     */
    triage: (input: NoticeInput) => Promise<string | undefined>
    /** What a Familiar's memory, and so its judgement turns, runs on. */
    memoryOf: (tx: Tx, record: FamiliarRecord) => Promise<ModelChoice>
    /** The models automatic monitors' suggestion calls run on. */
    models: SetupOptions['models']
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
    onRepeats: async (tx, monitor, repeats) => {
      await startDelivery(tx, delivery, monitor, { repeats })
    },
    report: options.report,
  })
  void harness.closed.then(() => evaluator.stop())

  /** Changes the webhooks through the evaluator, their copy's one writer. */
  const changeWebhook = (
    id: string,
    change: (webhook: Webhook, tx: Tx) => void | Promise<void>,
  ) =>
    evaluator.change(async (tx) =>
      change(existingWebhook(await tx.doc(Webhooks), id), tx),
    )

  /** The webhook `id`'s latest values as of now, newest first. */
  const valuesOf = async (id: string) =>
    [
      ...((await harness.snapshot(WebhookValues, id, context))?.values ?? []),
    ].sort((a, b) => b.at - a.at)

  const allWebhooks = async () =>
    (await harness.snapshot(Webhooks, context)) ?? { webhooks: {} }

  const api: WorkspaceMonitorsApi = {
    webhooks: {
      list: async () => {
        const { webhooks } = await allWebhooks()
        return Promise.all(
          Object.values(webhooks).map(async (webhook) => {
            const last = newestOf(await valuesOf(webhook.id))?.at
            return {
              ...webhook,
              ...(last !== undefined && { last }),
              monitors: evaluator
                .monitors()
                .filter((monitor) =>
                  readsThrough(monitor, { webhook: webhook.id }),
                ).length,
            }
          }),
        )
      },
      add: ({ name }) =>
        evaluator.change(async (tx) =>
          addWebhook(await tx.doc(Webhooks), name, now()),
        ),
      // Losing a webhook ends the monitors that read it.
      remove: (id) =>
        changeWebhook(id, async ({ familiars }, tx) => {
          await removeReaders(tx, { webhook: id }, [...familiars])
          await tx.retireDoc(WebhookValues, id)
          delete (await tx.doc(Webhooks)).webhooks[id]
        }),
      use: (id, familiar, on) =>
        changeWebhook(id, async (webhook, tx) => {
          if (!Object.hasOwn((await tx.doc(Familiars)).familiars, familiar)) {
            throw new WebhookError(`No Familiar ${familiar}.`)
          }
          useWebhook(webhook, familiar, on)
          if (!on) {
            await removeReaders(tx, { webhook: id }, [familiar])
          }
        }),
      values: async (id) => {
        existingWebhook(await allWebhooks(), id)
        return valuesOf(id)
      },
    },
    receive: async (token, message) => {
      const { webhooks } = await allWebhooks()
      const webhook = Object.values(webhooks).find(
        (webhook) => webhook.token === token,
      )
      return webhook ? evaluator.receive(webhook.id, message) : 'unknown'
    },
    health: evaluator.health,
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
   * Why `monitor`'s picture can't be taken, if so: its tool is refused (not
   * read-only, set to ask first, or args that don't fit) while its
   * connection is up. One that's down, or a failed call, still makes a
   * monitor; whether the Familiar may use it is checked in the commit.
   */
  const pictureProblems = async (
    familiar: FamiliarId,
    { picture }: NewMonitor,
  ): Promise<MonitorProblem[]> => {
    if (
      !picture ||
      (await tools.read({ familiar, ...picture })).outcome !== 'unavailable'
    ) {
      return []
    }
    const server = mcpServerOfTool(picture.tool)
    const up = (await tools.list(familiar)).some(
      ({ name }) => mcpServerOfTool(name) === server,
    )
    return up
      ? [
          {
            code: 'access',
            path: 'picture.tool',
            message: `${picture.tool} can't be read: it must be one of this Familiar's read-only tools, not set to ask first, and its args must fit.`,
          },
        ]
      : []
  }

  /**
   * Reads each resource `monitor` names once, by source key: the values its
   * paths are checked against. A connection that is
   * down is unknown, as a failed read is, and still makes a monitor; a
   * resource that can't be subscribed to is a problem. Only through a
   * connection its Familiar uses, checked before anything is sent.
   */
  const readOnce = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const read = new Map<string, JsonValue | undefined>()
    const problems: MonitorProblem[] = []
    for (const [name, ref] of Object.entries(monitor.signals)) {
      const key = sourceKey(ref)
      if ('webhook' in ref || read.has(key)) {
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
          path: `signals.${name}.resource`,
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
   * Adds `monitor` for `familiar`. Refuses it with every
   * problem found, before anything is committed: its own fields first, then
   * what depends on the workspace. One made `by` a set-up step was never asked for, so
   * `step` gives its ID (see `addMonitor`) and what to tell its room it's
   * keeping an eye on, in the same commit. Nothing else is posted.
   */
  const create = async (
    familiar: FamiliarId,
    monitor: NewMonitor,
    by: MadeBy,
    step?: { id: string; about: string },
  ): Promise<AddedMonitor> => {
    if (!options.live) {
      throw new MonitorError("This host can't run monitors.")
    }
    const problems = monitorProblems(monitor)
    if (problems.length) {
      throw new MonitorError(problems)
    }
    const { actions, problems: unfit } = await checkActions(familiar, monitor)
    const unseen = await pictureProblems(familiar, monitor)
    const { read, problems: unread } = await readOnce(familiar, monitor)
    // In the mailbox, so no message comes between its checks and its start.
    return evaluator.change(
      async (tx) => {
        const added = await addMonitor(
          tx,
          familiar,
          { ...monitor, actions },
          now(),
          {
            uses: options.uses,
            resource: (ref) => read.get(sourceKey(ref)),
            found: [...unfit, ...unseen, ...unread],
            by,
            ...(step && { id: step.id }),
          },
        )
        if (step) {
          await options.post(
            tx,
            added.monitor.room,
            {
              kind: WATCHING_KIND,
              data: {
                familiar,
                monitor: added.monitor.id,
                about: step.about,
                at: now(),
              },
            },
            `monitor:${added.monitor.id}`,
          )
        }
        return added
      },
      // Unasked and already true: the person knows; tell them of the next time.
      ({ monitor: { id, trigger }, values, holds }) =>
        step && trigger.kind === 'state' && holds ? [{ id, values }] : [],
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

  /** The webhooks `familiar` may read, with their latest values. */
  const readableWebhooks = async (
    familiar: FamiliarId,
  ): Promise<ReadableWebhook[]> => {
    const state = await allWebhooks()
    return Promise.all(
      Object.values(state.webhooks)
        .filter(({ id }) => usesWebhook(state, id, familiar))
        .map(async ({ id, name }) => ({
          id,
          name,
          values: await valuesOf(id),
        })),
    )
  }

  const setup = createSetup(harness, {
    models: options.models,
    tools,
    memoryOf: options.memoryOf,
    admit: options.admit,
    webhooks: readableWebhooks,
    resources: options.resources.offered,
    // Never asked for: checked against what it watches and was stopped.
    create: (familiar, monitor, step) =>
      create(familiar, monitor, 'step', step),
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
            create,
            list,
            remove,
            seeLess: stepDown,
            context: async (familiar) => {
              const health = evaluator.health()
              const signals = new Map<string, ContextSignal>()
              for (const monitor of await list(familiar)) {
                for (const [name, ref] of Object.entries(monitor.signals)) {
                  const key = signalKey(ref)
                  const value = evaluator.valueOf(ref)
                  const status = health[sourceKey(ref)]?.status
                  const signal = signals.get(key) ?? {
                    key,
                    names: [],
                    ...(value !== undefined && { value }),
                    ...(status && { health: status }),
                  }
                  if (!signal.names.includes(name)) {
                    signal.names.push(name)
                  }
                  signals.set(key, signal)
                }
              }
              return [...signals.values()]
            },
            webhooks: readableWebhooks,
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
        create: (monitor) => create(familiar, monitor, 'asked'),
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
