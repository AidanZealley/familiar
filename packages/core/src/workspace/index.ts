import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai'
import {
  AgentDoc,
  createRegistry,
  Harness,
  type HarnessOptions,
  type ModelRef,
  type SessionEnd,
  type Storage,
  type Tx,
  type Wake,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import {
  createCodemodeExtension,
  type CodemodeToolOptions,
} from '@earendil-works/pi-durable/codemode'
import type { Allow } from '../access.ts'
import {
  createAccount,
  type AccountApi,
  type AccountOptions,
} from '../account/index.ts'
import {
  allConnections,
  type ConnectionsApi,
  type PluginFetch,
  type SecretStore,
} from '../connections/index.ts'
import { prunePluginToolSettings } from '../connections/tool-settings.ts'
import { createConversationExtension } from '../conversation/extension.ts'
import {
  installConversation,
  type ConversationApi,
} from '../conversation/index.ts'
import {
  findModelChoice,
  ModelError,
  modelKey,
  modelOptions,
  type ModelChoice,
  type ModelOption,
} from '../conversation/models.ts'
import {
  compactionOf,
  DEFAULT_CONTEXT_BUDGET,
  harnessOptions,
} from './harness.ts'
import { createUsage, type UsageApi } from '../usage/index.ts'
import { createMcp } from '../mcp/manager.ts'
import { McpServers, runsLocally } from '../mcp/servers.ts'
import type { McpApi, McpStdioFactory } from '../mcp/servers.ts'
import { createMemory, type MemoryApi } from '../memory/index.ts'
import type { Notify } from '../notify.ts'
import { createPersona } from '../persona.ts'
import { createQuestions, type QuestionsApi } from '../questions/index.ts'
import {
  createPlugins,
  familiarSecrets,
  openPlugins,
  type FamiliarPlugin,
} from '../plugins/index.ts'
import { createFiles, type FilesApi, type FileStore } from '../files/index.ts'
import {
  boundToolImages,
  createImages,
  imagesExtension,
  type ImagesApi,
  type ImagesOptions,
} from '../images/index.ts'
import { createRooms, type RoomsApi } from '../rooms/index.ts'
import { Shown } from '../rooms/log.ts'
import { Rooms } from '../rooms/rooms.ts'
import {
  checkMaxSchedules,
  createSchedules,
  type SchedulesApi,
} from '../schedules/index.ts'
import { checkTimeZone, createTime } from '../time.ts'
import { viewWatch } from '../pi/watch.ts'
import {
  change,
  checkIdentity,
  createFamiliar,
  ensureConversations,
  Familiars,
  familiarRecord,
  type FamiliarId,
  type FamiliarIdentity,
  type FamiliarsState as Registry,
} from './familiars.ts'
import { knownAs, namePeople, People, rename } from './people.ts'
import type { Author } from '../conversation/message.ts'
import {
  capabilitiesOf,
  DefaultCapabilities,
  giveCapabilities,
  reselect,
  setCapabilities,
  setDefaultCapabilities,
  type Available,
  type CapabilitiesChange,
  type FamiliarCapabilities,
} from './capabilities.ts'
import { OWN_CALLS } from './harness.ts'
import {
  ChosenDefaults,
  replaceModels,
  createModelSettings,
  type ModelDefaults,
  type ModelDefaultsChange,
} from './models.ts'
import { deleteRemovedSecrets, removeFamiliar } from './remove.ts'
import {
  createDecide,
  decisionChoices,
  offeredDecisionModels,
  type Decide,
  type DecisionOption,
} from './decisions.ts'
import { createToolRuns, type ToolRunsApi } from '../tool-runs/index.ts'
import {
  createMonitors,
  createProactive,
  MAX_PROACTIVE_CALLS,
  type MonitorsApi,
  type WorkspaceMonitorsApi,
} from '../monitors/index.ts'
import { checkFromNow } from '../monitors/setup.ts'

export type { FamiliarId, FamiliarIdentity } from './familiars.ts'
export type {
  CapabilitiesChange,
  FamiliarCapabilities,
} from './capabilities.ts'
export { CapabilityError } from './capabilities.ts'
export type { ModelDefaults, ModelDefaultsChange } from './models.ts'
export type {
  Decide,
  DecisionAnswers,
  DecisionData,
  DecisionFor,
  DecisionOption,
} from './decisions.ts'

export type WorkspaceOptions = {
  /**
   * Host policy for room tool calls. Supplying it enables the approval-gated
   * tools and shares familiar personas with one another in this workspace.
   * Hosts can pass the same policy they use for HTTP.
   */
  allowRoomTools?: Allow
  storage: Storage
  models: Models
  /**
   * What Familiars' chats run on by default, until the owner chooses
   * another default (`setModelDefaults`) or a Familiar its own. Must be one
   * of `modelChoices`.
   */
  chatModel: ModelRef
  /**
   * What memory's filing and consolidation run on by default, at its level
   * in `modelChoices`, until the owner chooses another default or a Familiar
   * its own: background memory work needs less than a chat does, so it can
   * run on a cheaper model. Must be one of `modelChoices`. Default
   * `chatModel`.
   */
  memoryModel?: ModelRef
  /**
   * The owner's IANA time zone, such as `Europe/London`. Familiar reads every
   * calendar in it: dates in memory and its nightly 04:00 tidy, schedules'
   * times and repeats, and current_time's answer. Instants
   * (`now`) don't depend on it. Pass the same zone on every open; changing it
   * affects future calendar calculations, not stored instants or dates.
   */
  timeZone: string
  /**
   * The models this installation offers, each with the level it starts on:
   * the ones a chat may switch between, and that a Familiar may run its
   * memory's calls on. Compaction is sized for each. Must include `chatModel`
   * and any `memoryModel`. Default: only `chatModel`, at medium.
   */
  modelChoices?: readonly ModelChoice[]
  /**
   * What every Familiar should know about this host, after its own persona,
   * such as how the host's UI renders replies. Core still adds what its own
   * features need: how the conversation, memory, schedules and tools work.
   */
  hostInstructions?: string
  /**
   * Lets the owner sign in and out of one provider through `models`,
   * and notices when the login stops working. Without it, the host keeps
   * `models`' credentials working itself, and a request they fail fails like
   * any other.
   */
  account?: AccountOptions
  /**
   * Tools beyond core's, grouped with the secrets they share. Each Familiar
   * opts in to the plugins and MCP connections it uses.
   */
  plugins?: readonly FamiliarPlugin[]
  /**
   * The plugins and MCP connections, by name, a new Familiar uses unless
   * whoever creates it chooses: the workspace's default tools. Fills them in
   * on the first open only; after that they're the workspace's to change,
   * with `setDefaultCapabilities`. Default none.
   */
  defaultCapabilities?: CapabilitiesChange
  /**
   * What people are called at first, by host author ID, such as the
   * daemon's owner: Familiars call each that until they choose another name
   * (`people.rename`), which then wins over the name `authenticate` gives.
   * Fills them in on the first open only. Default none: everyone is called
   * what the host names them.
   */
  people?: readonly Author[]
  /**
   * Where plugins' and MCP servers' secrets are kept. Give each workspace
   * its own: nothing in a secret's key names its workspace, so two sharing
   * one would share their secrets. Without it, every secret is missing.
   */
  secrets?: SecretStore
  /**
   * How tools reach the network. A model can be talked into fetching any
   * URL, so if this process can reach private, loopback or tailnet addresses,
   * this must refuse them, at connection time and on every redirect. Default:
   * on Node, a fetch that refuses every address that isn't public; elsewhere,
   * such as a Worker or a browser, which can't reach them, the runtime's.
   */
  fetch?: PluginFetch
  /** Owner-configured MCP endpoints, including private networks. Never used by plugins. */
  mcpFetch?: PluginFetch
  /** Optional host factory for owner-configured local MCP commands. */
  mcpStdio?: McpStdioFactory
  /**
   * How images are prepared, those people send and those tools show them: decoded, turned upright, shrunk
   * and re-encoded to fit `IMAGE_LIMITS`, then kept in the workspace's own
   * storage. Without it, uploads are refused as `unavailable` and messages
   * carry words only.
   */
  images?: ImagesOptions
  /**
   * Where files people send are kept. Without it, uploads are refused as
   * `unavailable`.
   */
  files?: FileStore
  /**
   * Runs the scripts of the `codemode` tool, which every chat has: MCP
   * servers in code mode are reached only through it.
   */
  codemodeSandbox: CodemodeToolOptions['sandbox']
  /**
   * Roughly how many tokens each request may send, whatever the model's context
   * window; older conversation is compacted into a summary to stay under it.
   * Higher keeps more conversation verbatim, but every request pays for all of
   * it, in money or subscription limits, latency and the model's attention.
   * Default 128,000.
   */
  contextBudget?: number
  /**
   * Delivers a notification: each scheduled run's reply, or its prompt if
   * it went unanswered, each monitor's notice unless the monitor is quiet,
   * and whatever plugins send. A run that stayed quiet notifies no one.
   * Without it, schedules still run in the chat and notices are still
   * posted. Scheduled runs and notices pass a `NotificationContext` with
   * the schedule's or monitor's ID and stored creator; the host chooses who sees it and how,
   * such as Web Push or its own notification system. Familiar never picks
   * recipients, and the creator isn't one by default.
   */
  notify?: Notify
  /**
   * The most schedules each Familiar keeps at once; the schedule tool refuses
   * more until one is cancelled. A positive whole number. Default
   * `DEFAULT_MAX_SCHEDULES`, 50.
   */
  maxSchedules?: number
  /**
   * The most proactive model calls (monitors' triage and judgement turns)
   * the workspace makes in a calendar month in its zone; past it, notices
   * go as written. Zero makes none. Default `MAX_PROACTIVE_CALLS`, 300.
   */
  maxProactiveCalls?: number
  now?: HarnessOptions['now']
  setTimer?: HarnessOptions['setTimer']
  /**
   * For hosts whose process can be evicted between requests, such as a
   * Durable Object. With it, Familiar arms no timer for sleeping work
   * (schedules, memory's clock, retries); it calls this after opening and whenever
   * `wake()` changes, and the host keeps its own wakeup armed and calls
   * `resume()` when it fires. Called after the commit that changed the value,
   * so arm a recovery wakeup before opening and before each call that can
   * start work. Must not block. Without it, an in-process timer resumes
   * sleeping work, as in the daemon. With it, Familiars can't create
   * monitors, whose evaluator needs a process that stays up.
   */
  onWake?: (wake: Wake) => void
  /**
   * Hears what went wrong in background work without stopping it, such as a
   * memory call that failed or notes filing left out. Familiar's own report
   * messages name what failed, never what anyone said. Must not block.
   */
  onReport?: HarnessOptions['onReport']
}

/**
 * One Familiar in a workspace: its chat's model, memory and schedules.
 * People talk to it in rooms (`Workspace.rooms`).
 */
export type WorkspaceFamiliar = ConversationApi & {
  id: FamiliarId
  /**
   * Puts its chat on one of `models()` instead of the workspace's default,
   * on the level last picked for it, else its default. Throws a ModelError
   * for any other model. `familiars.update` returns it to the default.
   */
  setModel(model: ModelRef): Promise<void>
  memory: MemoryApi
  schedules: SchedulesApi
  /** What it keeps an eye on for people. */
  monitors: MonitorsApi
  /**
   * Which of the workspace's plugins and MCP connections it uses. It opts
   * in: one added to the workspace later is off until it's turned on here.
   */
  capabilities(): Promise<FamiliarCapabilities>
  /**
   * Changes what it uses, from its next request; each list given replaces
   * that kind's. Throws a CapabilityError for a name the workspace hasn't.
   */
  setCapabilities(change: CapabilitiesChange): Promise<void>
}

export type FamiliarSummary = FamiliarIdentity & { id: FamiliarId }

/** Who each Familiar is, by FamiliarId. */
export type FamiliarsState = { familiars: Record<string, FamiliarIdentity> }

/** The registry as people see it: who each Familiar is, without its workings. */
const identities = (registry: Readonly<Registry> | null): FamiliarsState => ({
  familiars: Object.fromEntries(
    Object.entries(registry?.familiars ?? {}).map(
      ([id, { name, persona, avatar, chatModel, memoryModel }]) => [
        id,
        {
          name,
          ...(persona !== undefined && { persona }),
          ...(avatar !== undefined && { avatar }),
          ...(chatModel !== undefined && { chatModel }),
          ...(memoryModel !== undefined && { memoryModel }),
        },
      ],
    ),
  ),
})

/**
 * A change to who a Familiar is. A `null` persona returns it to the
 * default, a `null` avatar to the one its ID derives, and a `null`
 * chatModel or memoryModel to the workspace's default.
 */
export type FamiliarChange = {
  name?: string
  persona?: string | null
  avatar?: string | null
  chatModel?: ModelRef | null
  memoryModel?: ModelRef | null
}

/**
 * Familiars, with what they share: the store, plugins, MCP connections and
 * the model login. Each Familiar has its own chat, memory and schedules.
 */
export type Workspace = {
  familiars: {
    list(): Promise<FamiliarSummary[]>
    /** Who each Familiar is, then every change. */
    watch(): Promise<WatchHandle<FamiliarsState>>
    /** An open Familiar, or undefined if there's no such Familiar. */
    get(id: FamiliarId): WorkspaceFamiliar | undefined
    /**
     * Creates one using `capabilities`, or else the workspace's default
     * tools. Throws a TypeError for a blank name or persona, or a chatModel
     * or memoryModel that isn't one of `modelChoices`, and a CapabilityError
     * for a plugin or connection the workspace hasn't.
     */
    create(
      identity: FamiliarIdentity & { capabilities?: CapabilitiesChange },
    ): Promise<WorkspaceFamiliar>
    /**
     * Changes who it is and its chatModel from its next request, and its
     * memoryModel from its next memory call. Throws a TypeError for a blank
     * name or persona, or a model that isn't one of `modelChoices`.
     */
    update(id: FamiliarId, change: FamiliarChange): Promise<void>
    /**
     * Removes it: stops its work and retires its configuration and memory.
     * It leaves every named room, which opens one it led and archives one
     * it leaves empty; its DMs stay readable but take no new messages.
     * Rooms keep its replies, under its name then. Then deletes its saved
     * logins. Throws for no such Familiar, or if deleting its logins
     * failed: it's removed, and the next open deletes them.
     */
    remove(id: FamiliarId): Promise<void>
  }
  /**
   * What Familiars call people. Hosts say who each request's author is; a
   * person's chosen name wins over the host's on each message they post
   * from then on, in the room log and what Familiars are shown.
   */
  people: {
    /** `author` as Familiars know them: with the name they chose, if any. */
    get(author: Author): Promise<Author>
    /** `get(author)`, then every change to it. */
    watch(author: Author): Promise<WatchHandle<Author>>
    /**
     * Calls the person `id`, a host author ID, `name` from their next
     * message. Throws a TypeError for a blank or overlong name.
     */
    rename(id: string, name: string): Promise<void>
  }
  /** The plugins and MCP connections a new Familiar uses by default. */
  defaultCapabilities(): Promise<FamiliarCapabilities>
  /**
   * Changes the default tools for Familiars created from now on; each list
   * given replaces that kind's. Throws a CapabilityError for a name the
   * workspace hasn't.
   */
  setDefaultCapabilities(change: CapabilitiesChange): Promise<void>
  /** The models a Familiar may run on, with their names and levels. */
  modelOptions(): ModelOption[]
  /**
   * The decision models the workspace may choose: the classifier models
   * the providers with a credential offered when it opened.
   */
  decisionOptions(): DecisionOption[]
  /**
   * What Familiars' chats and memory run on unless they choose their own,
   * and what the workspace's decisions run on.
   */
  modelDefaults(): Promise<ModelDefaults>
  /**
   * Changes the defaults; each model given replaces that job's. A Familiar
   * that follows the chat default moves from its next request. Throws a
   * TypeError for a model that isn't one of `modelChoices`, or a decision
   * model that isn't one of `decisionOptions`.
   */
  setModelDefaults(change: ModelDefaultsChange): Promise<void>
  /**
   * Asks the decision model, if the workspace has one, a few questions over
   * fixed options. Hosts use it for their own small decisions, such as who
   * spoken words are for.
   */
  decide: Decide
  /**
   * Where people talk to Familiars: DMs, one per Familiar and person, and
   * named rooms with one or more Familiars.
   */
  rooms: RoomsApi
  /** The images messages carry: uploaded first, then named by a message. */
  images: ImagesApi
  /** The files messages carry: uploaded first, then named by a message. */
  files: FilesApi
  /** Settles on dismissal or a storage failure. Failed instances must be reopened. */
  readonly closed: Promise<SessionEnd>
  /** The owner's login with a model provider, if the host passed `account`. */
  account?: AccountApi
  connections: ConnectionsApi
  mcp: McpApi
  /** A Familiar's connection tools, run by a person with no model. */
  tools: ToolRunsApi
  /** Where monitors' values come from, and the way in for webhooks. */
  monitors: WorkspaceMonitorsApi
  /** Questions for the person while Familiars work, which the chat shows. */
  questions: Pick<QuestionsApi, 'answer'>
  /** The plugins it was opened with, whose routes `createHttpApi` mounts. */
  plugins: readonly FamiliarPlugin[]
  /** What Familiars' model calls cost: over a window, call by call, and in all. */
  usage: UsageApi
  /**
   * When the workspace next needs a running process: `active` while work can
   * run now or is running, `at` for the earliest sleep. For hosts that pass
   * `onWake`.
   */
  wake(): Wake
  /** Runs work that is due or that a lost process left. A host's wakeup calls it. */
  resume(): void
  dismiss(): Promise<void>
}

/**
 * Opens a workspace over its storage, resuming whatever its Familiars were
 * doing, and starts their background work. One process per storage; `dismiss()` it when done.
 */
export async function openWorkspace(
  options: WorkspaceOptions,
): Promise<Workspace> {
  const context = BACKGROUND_CONTEXT
  const budget = options.contextBudget ?? DEFAULT_CONTEXT_BUDGET
  const modelChoices = options.modelChoices ?? [
    { model: options.chatModel, thinkingLevel: 'medium' },
  ]
  checkTimeZone(options.timeZone)
  // Every choice resolved once, so a catalog missing one fails at startup.
  const offered = modelOptions(options.models, modelChoices)
  const decisions = decisionChoices(await offeredDecisionModels(options.models))
  const settings = createModelSettings(
    offered,
    {
      chat: options.chatModel,
      memory: options.memoryModel ?? options.chatModel,
    },
    decisions,
  )
  settings.check(options.chatModel)
  settings.check(options.memoryModel ?? options.chatModel)
  // Checked before storage opens, like the zone.
  const maxSchedules = checkMaxSchedules(options.maxSchedules)
  const maxProactiveCalls = options.maxProactiveCalls ?? MAX_PROACTIVE_CALLS
  if (!Number.isSafeInteger(maxProactiveCalls) || maxProactiveCalls < 0) {
    throw new Error('maxProactiveCalls must be a whole number.')
  }
  const account =
    options.account && (await createAccount(options.models, options.account))

  try {
    // Extensions can be installed after opening: nothing runs until resume().
    const registry = createRegistry()

    const harness = await Harness.open(
      options.storage,
      harnessOptions({ ...options, modelChoices }, registry, budget),
      context,
    )

    const images = createImages(
      harness,
      options.images,
      options.now ?? Date.now,
    )
    const decide = createDecide(harness, options.models, decisions, context)
    const memory = createMemory(harness, {
      now: options.now ?? Date.now,
      memoryModelOf: settings.memoryOf,
      timeZone: options.timeZone,
      decide,
    })

    const rooms = createRooms(harness, {
      images,
      recallFor: memory.recallFor,
      allowTools: options.allowRoomTools,
      files: options.files,
      timeZone: options.timeZone,
      now: options.now ?? Date.now,
    })
    const schedules = createSchedules({
      notify: options.notify,
      timeZone: options.timeZone,
      maxSchedules,
      post: rooms.postScheduled,
    })

    const questions = createQuestions(harness, {
      registry: () => registry.snapshot(),
      notify: options.notify,
      now: options.now,
    })

    // Runs read MCP and capabilities, which exist further down, only when
    // a person runs a tool.
    const toolRuns = createToolRuns(harness, {
      registry: () => registry.snapshot(),
      capabilities: async (familiar) =>
        capabilitiesOf(
          await harness.snapshot(AgentDoc, familiar, context),
          available(),
        ),
      invoke: (input) => mcp.call(input),
      record: rooms.postToolRun,
      now: options.now ?? Date.now,
    })
    // Nothing runs yet, so any run still under way was cut off by a stop.
    await toolRuns.recover()
    const usage = createUsage(harness, {
      timeZone: options.timeZone,
      now: options.now ?? Date.now,
    })
    const proactive = createProactive({
      harness,
      models: options.models,
      decide,
      usage,
      cap: maxProactiveCalls,
      timeZone: options.timeZone,
      now: options.now ?? Date.now,
      context,
    })
    /** The MCP connections `familiar` uses, as of `tx`. */
    const connectionsOf = async (tx: Tx, familiar: FamiliarId) => {
      const servers = (await tx.doc(McpServers)).servers.map(({ name }) => name)
      return capabilitiesOf(
        await tx.doc(AgentDoc, familiar),
        available(),
      ).mcp.filter((connection) => servers.includes(connection))
    }
    const monitors = createMonitors(harness, {
      tools: toolRuns,
      triage: proactive.notice,
      memoryOf: settings.memoryOf,
      models: options.models,
      connections: connectionsOf,
      admit: proactive.admit,
      timeZone: options.timeZone,
      images,
      post: rooms.postNotice,
      notify: options.notify,
      // A host that can be evicted can't keep an evaluator running.
      live: !options.onWake,
      // Read in the commit that adds a monitor, which every removal of a
      // connection, or a Familiar's use of one, also commits through.
      uses: async (tx, familiar, connection) =>
        (await connectionsOf(tx, familiar)).includes(connection),
      local: async (tx, connection) => {
        const server = (await tx.doc(McpServers)).servers.find(
          ({ name }) => name === connection,
        )
        return !!server && runsLocally(server)
      },
      // Through the connections, which exist further down, once monitors run.
      resources: {
        subscribe: (resource, listener) =>
          mcp.resources.subscribe(resource, listener),
        read: (resource) => mcp.resources.read(resource),
        offered: async (familiar) => {
          const { mcp: used } = capabilitiesOf(
            await harness.snapshot(AgentDoc, familiar, context),
            available(),
          )
          const offered = await Promise.all(
            used.map(async (connection) =>
              (await mcp.resources.list(connection).catch(() => [])).map(
                (resource) => ({ connection, ...resource }),
              ),
            ),
          )
          return offered.flat()
        },
      },
      now: options.now ?? Date.now,
      ...(options.setTimer && { setTimer: options.setTimer }),
      report: (error) =>
        options.onReport?.({
          kind: 'extension_error',
          extension: 'familiar.monitors',
          error,
        }),
    })

    const plugins = createPlugins({
      plugins: options.plugins ?? [],
      questions,
      secrets: options.secrets,
      fetch: options.fetch,
      notify: options.notify,
      timeZone: options.timeZone,
      connectionTools: toolRuns.list,
    })

    // Every Familiar shares these; each tool, hook and section finds whose
    // conversation it runs in with familiarOf. Plugins last, so core's
    // tools and sections come first.
    const extensions = [
      ...[
        createPersona(options.hostInstructions, !!options.allowRoomTools),
        createConversationExtension(!!options.allowRoomTools),
        ...(account ? [account.extension] : []),
        createTime(options.timeZone),
        imagesExtension,
        boundToolImages(options.images),
        ...memory.extensions,
        schedules.extension,
        monitors.extension,
        rooms.extension,
        questions.extension,
        createCodemodeExtension({
          sandbox: options.codemodeSandbox,
          // Code-mode servers list their tools' names in their namespace
          // line; scripts read declarations with `describeTool()`.
          inlineBudget: 0,
          models: false,
        }),
      ].map(plugins.provide),
      ...plugins.extensions,
    ]

    for (const extension of extensions) {
      registry.install(extension)
    }

    const mcp = await createMcp(harness, registry, {
      fetch: options.mcpFetch,
      stdio: options.mcpStdio,
      secrets: options.secrets,
      questions,
      // Losing a connection removes the monitors that read its tools.
      commitRemoval: (name, remove) =>
        monitors.change(async (tx) => {
          const everyone = Object.keys((await tx.doc(Familiars)).familiars)
          await monitors.removeReaders(
            tx,
            { connection: name },
            everyone.map(Number) as FamiliarId[],
          )
          await remove(tx)
        }),
    })
    registry.install(mcp.extension)
    registry.install(monitors.setupExtension)

    // What people are called, on the first open only, as with the default
    // tools below.
    if ((await harness.snapshot(People, context)) === undefined) {
      await harness.commit(
        (tx) => namePeople(tx, options.people ?? []),
        context,
      )
    }
    // The registries exist from the first open, so watches attach to them.
    await harness.commit(async (tx) => {
      for (const familiar of await ensureConversations(tx)) {
        await checkFromNow(tx, familiar)
      }
      await tx.doc(Rooms)
      await tx.doc(Shown)
      await questions.clear(tx)
    }, context)
    await harness.commit(
      (tx) =>
        prunePluginToolSettings(
          tx,
          (options.plugins ?? []).map(({ name }) => name),
        ),
      context,
    )

    // What a Familiar can be given: the workspace's now.
    const available = (): Available => ({
      plugins: (options.plugins ?? []).map((plugin) => plugin.name),
      mcp: mcp.names(),
      installed: registry
        .snapshot()
        .installed()
        .map((extension) => extension.name)
        .filter((name) => !OWN_CALLS.has(name)),
    })
    // The host's default tools, on the first open only.
    if ((await harness.snapshot(DefaultCapabilities, context)) === undefined) {
      await harness.commit(
        (tx) =>
          setDefaultCapabilities(
            tx,
            available(),
            options.defaultCapabilities ?? {},
          ),
        context,
      )
    }

    await harness.commit(
      (tx) => replaceModels(tx, modelChoices, offered),
      context,
    )

    const opened = new Map<FamiliarId, WorkspaceFamiliar>()
    // Fires when who uses a plugin may have changed, for plugins' watches.
    const pluginUsers = new EventTarget()
    const pluginUsersChanged = () =>
      pluginUsers.dispatchEvent(new Event('change'))
    const open = async (id: FamiliarId) => {
      // Core as installed now, and what it chose.
      await harness.commit((tx) => reselect(tx, id, available()), context)
      const conversation = await installConversation(
        harness,
        id,
        offered,
        compactionOf(options.models, budget),
      )
      await harness.commit((tx) => settings.applyChatModels(tx, [id]), context)
      const familiar: WorkspaceFamiliar = {
        id,
        ...conversation,
        setModel: async (model) => {
          if (!findModelChoice(modelChoices, model)) {
            throw new ModelError(`${modelKey(model)} is not a model choice.`)
          }
          await update(id, { chatModel: model })
        },
        memory: await memory.open(id),
        schedules: await schedules.open(harness, id),
        monitors: await monitors.open(id),
        capabilities: async () =>
          capabilitiesOf(
            await harness.snapshot(AgentDoc, id, context),
            available(),
          ),
        setCapabilities: async (change) => {
          // A connection it no longer uses takes its monitors on it along.
          await monitors.change(async (tx) => {
            const mcpOf = async () =>
              capabilitiesOf(await tx.doc(AgentDoc, id), available()).mcp
            const before = await mcpOf()
            await setCapabilities(tx, id, available(), change)
            const after = new Set(await mcpOf())
            for (const connection of before.filter(
              (name) => !after.has(name),
            )) {
              await monitors.removeReaders(tx, { connection }, [id])
            }
          })
          pluginUsersChanged()
        },
      }
      opened.set(id, familiar)
      return familiar
    }

    const update = async (
      id: FamiliarId,
      { name, persona, avatar, chatModel, memoryModel }: FamiliarChange,
    ) => {
      checkIdentity({
        name,
        persona: persona ?? undefined,
        avatar: avatar ?? undefined,
      })
      for (const model of [chatModel, memoryModel]) {
        if (model) {
          settings.check(model)
        }
      }
      await harness.commit(async (tx) => {
        const record = await familiarRecord(tx, id)
        if (name !== undefined) {
          record.name = name
        }
        change(record, 'persona', persona)
        change(record, 'avatar', avatar)
        change(record, 'chatModel', chatModel)
        change(record, 'memoryModel', memoryModel)
        if (chatModel !== undefined) {
          await settings.applyChatModels(tx, [id])
        }
      }, context)
    }

    const list = async () =>
      Object.entries(
        identities((await harness.snapshot(Familiars, context)) ?? null)
          .familiars,
      ).map(([id, identity]) => ({ id: Number(id) as FamiliarId, ...identity }))

    for (const { id } of await list()) {
      await open(id)
    }
    // From what's stored: pushed values, and states with their windows.
    await monitors.start()

    const close = async () => {
      account?.close()
      try {
        await harness.close(context)
      } finally {
        await mcp.close()
      }
    }

    const perFamiliar =
      options.secrets && familiarSecrets(options.secrets, options.plugins ?? [])
    // Logins a removal left, as when the process stopped before deleting
    // them. A store that fails now leaves them for the next open.
    await deleteRemovedSecrets(harness, perFamiliar, context).catch(() => {})
    const closePlugins = await openPlugins(options.plugins ?? [], {
      familiarSecrets: perFamiliar,
      usersOf: async (plugin) => {
        const users: FamiliarId[] = []
        for (const { id } of await list()) {
          const agent = await harness.snapshot(AgentDoc, id, context)
          if (capabilitiesOf(agent, available()).plugins.includes(plugin)) {
            users.push(id)
          }
        }
        return users
      },
      changes: pluginUsers,
    }).catch(async (error: unknown) => {
      await close()
      throw error
    })
    // Plugins close however the workspace closes: dismissed, or its storage
    // failed, even while they were opening. Then no secret write they began
    // outlives it.
    const pluginsClosed = harness.closed.then(async () => {
      try {
        await closePlugins()
      } finally {
        await perFamiliar?.close()
      }
    })

    // Finish whatever the last process left unfinished, once plugins know
    // the workspace: a resumed tool call may reach one.
    harness.resume()

    return {
      familiars: {
        list,
        watch: async () =>
          viewWatch((await harness.watchDoc(Familiars, context))!, identities),
        get: (id) => opened.get(id),
        create: async ({ capabilities, ...identity }) => {
          for (const model of [identity.chatModel, identity.memoryModel]) {
            if (model) {
              settings.check(model)
            }
          }
          const familiar = await open(
            await harness.commit(async (tx) => {
              const id = await createFamiliar(tx, identity)
              await giveCapabilities(tx, id, available(), capabilities)
              return id
            }, context),
          )
          pluginUsersChanged()
          return familiar
        },
        update,
        remove: async (id) => {
          await removeFamiliar(harness, id, context, monitors.change)
          opened.delete(id)
          pluginUsersChanged()
          // Last: if it fails, the Familiar is still removed, and the next
          // open deletes its logins.
          await deleteRemovedSecrets(harness, perFamiliar, context)
        },
      },
      people: {
        get: async (author) =>
          knownAs(await harness.snapshot(People, context), author),
        // Opening the workspace creates it.
        watch: async (author) =>
          viewWatch((await harness.watchDoc(People, context))!, (state) =>
            knownAs(state, author),
          ),
        rename: (id, name) =>
          harness.commit((tx) => rename(tx, id, name), context),
      },
      defaultCapabilities: async () =>
        (await harness.snapshot(DefaultCapabilities, context))!,
      setDefaultCapabilities: (change) =>
        harness.commit(
          (tx) => setDefaultCapabilities(tx, available(), change),
          context,
        ),
      modelOptions: () => offered,
      decisionOptions: () => decisions.options,
      decide,
      modelDefaults: async () =>
        settings.defaults(await harness.snapshot(ChosenDefaults, context)),
      setModelDefaults: (change) =>
        harness.commit((tx) => settings.setDefaults(tx, change), context),
      rooms: rooms.api,
      files: createFiles(options.files),
      images,
      account: account?.api,
      mcp: mcp.api,
      tools: toolRuns,
      monitors: monitors.api,
      connections: allConnections(
        plugins.api,
        mcp.connections,
        options.secrets,
        harness,
      ),
      questions: { answer: questions.answer },
      plugins: options.plugins ?? [],
      usage,
      // Settles once plugins have closed too, so hosts never cut their
      // clean-up short. A failed clean-up is reported by `dismiss()`.
      closed: harness.closed.then(async (end) => {
        await pluginsClosed.catch(() => {})
        return end
      }),
      wake: () => harness.wake(),
      resume: () => harness.resume(),
      dismiss: async () => {
        try {
          await close()
        } finally {
          await pluginsClosed
        }
      },
    }
  } catch (error) {
    account?.close()
    throw error
  }
}
