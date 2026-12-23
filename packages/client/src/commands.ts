import { hc } from 'hono/client'
import { upload, type UploadOptions } from './uploads.ts'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { JsonObject, ModelRef } from '@earendil-works/pi-durable'
import type {
  AUTO_CODE_TOKENS as CoreAutoCodeTokens,
  Answer,
  HttpApi,
  ToolRead,
  ToolRun,
  HistoryQuery,
  Connection as ConnectionKey,
  ConnectionInfo,
  CapabilitiesChange,
  FamiliarCapabilities,
  FamiliarIdentity,
  FamiliarSummary,
  FileRef,
  ImageRef,
  JournalLine,
  McpMode,
  McpServer,
  Mention,
  ModelDefaults,
  ModelDefaultsChange,
  DecisionOption,
  ModelOption,
  ModelSetting,
  LatestValue,
  MonitorView,
  Webhook,
  WebhookView,
  Proactivity,
  SeeLess,
  RunOrigin,
  ToolSettings,
  Question,
  PageState,
  PushSubscriptionJson,
  RoomSummary,
  ContextUse,
  UsagePage,
  UsageSummary,
} from '@familiar-ai/core/http'

/**
 * Above this weight, in estimated tokens, a server with no mode chosen is in
 * code mode. Core's, typed against it without loading its runtime.
 */
export const AUTO_CODE_TOKENS: typeof CoreAutoCodeTokens = 3000

/** A named room's setup, by Familiar IDs. */
export type RoomSetup = { name: string; familiars: number[] }

/** A change to a named room; `archived: false` unarchives it. */
export type RoomChange = Partial<RoomSetup> & {
  archived?: false
}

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
  memoryModel?: ModelSetting | null
}

export type Api = ReturnType<typeof hc<HttpApi>>

/** The typed client for an API at `baseUrl`, through `fetch`. */
export const createApi = (baseUrl: string, fetch: typeof globalThis.fetch) =>
  hc<HttpApi>(baseUrl, { fetch })

/** Rejects on an error status, which fetch doesn't. */
const succeed = async (request: Promise<Response>) => {
  const response = await request
  if (!response.ok) {
    throw await failed(response)
  }
}

/** What a response's success statuses carry. */
type Success<R> = R extends { ok: true; json(): Promise<infer T> } ? T : never

/** The body of a successful response; rejects on an error status. */
const read = async <R extends Response>(request: Promise<R>) => {
  const response = await request
  if (!response.ok) {
    throw await failed(response)
  }
  return (await response.json()) as Success<R>
}

/** What the workspace does: its login, push, connections, Familiars, rooms and the person's name. */
export const workspaceCommands = (api: Api) => ({
  me: {
    /** What Familiars call the signed-in person from their next message. */
    rename: (name: string) => succeed(api.me.$patch({ json: { name } })),
  },
  account: {
    signIn: () => succeed(api.account['sign-in'].$post()),
    answerSignIn: (text: string) =>
      succeed(api.account['sign-in'].answer.$post({ json: { text } })),
    cancelSignIn: () => succeed(api.account['sign-in'].$delete()),
    signOut: () => succeed(api.account['sign-out'].$post()),
  },
  push: {
    /** The VAPID key, or undefined when the host has no push. */
    key: async () => {
      const response = await api.push.key.$get()
      if (response.status === 404) {
        return undefined
      }
      if (!response.ok) {
        throw await failed(response)
      }
      return (await response.json()).key
    },
    subscribe: (subscription: PushSubscriptionJson) =>
      succeed(api.push.subscriptions.$post({ json: subscription })),
    unsubscribe: (subscription: PushSubscriptionJson) =>
      succeed(api.push.subscriptions.$delete({ json: subscription })),
  },
  connections: {
    list: (): Promise<ConnectionInfo[]> => read(api.connections.$get()),
    setSecret: (connection: ConnectionKey, secret: string, value: string) =>
      succeed(
        api.connections[':kind'][':name'].secrets[':secret'].$put({
          param: { ...connection, secret },
          json: { value },
        }),
      ),
    deleteSecret: (connection: ConnectionKey, secret: string) =>
      succeed(
        api.connections[':kind'][':name'].secrets[':secret'].$delete({
          param: { ...connection, secret },
        }),
      ),
    updateToolSettings: (
      connection: ConnectionKey,
      tool: string,
      change: Partial<ToolSettings>,
    ) =>
      succeed(
        api.connections[':kind'][':name'].tools[':tool'].settings.$patch({
          param: { ...connection, tool },
          json: change,
        }),
      ),
  },
  mcp: {
    monitorCount: async (name: string): Promise<number> =>
      (await read(api.mcp[':name']['monitor-count'].$get({ param: { name } })))
        .count,
    add: (server: McpServer) => succeed(api.mcp.$post({ json: server })),
    remove: (name: string) =>
      succeed(api.mcp[':name'].$delete({ param: { name } })),
    reconnect: (name: string) =>
      succeed(api.mcp[':name'].reconnect.$post({ param: { name } })),
    /** Returns the count to confirm if switching off would remove monitors. */
    setListenForUpdates: async (
      name: string,
      enabled: boolean,
      confirmed = 0,
    ) => {
      const response = await api.mcp[':name']['live-updates'].$patch({
        param: { name },
        json: { enabled, confirmed },
      })
      if (response.status === 409) {
        return (await response.json()).count
      }
      if (!response.ok) {
        throw await failed(response)
      }
      return 0
    },
    /** Drops its token unless it still takes one at the same origin. */
    setTransport: (name: string, transport: McpServer['transport']) =>
      succeed(
        api.mcp[':name'].transport.$put({ param: { name }, json: transport }),
      ),
    /** Null lets the server's weight decide. */
    setMode: (name: string, mode: McpMode | null) =>
      succeed(api.mcp[':name'].$patch({ param: { name }, json: { mode } })),
  },
  familiars: {
    list: (): Promise<FamiliarSummary[]> => read(api.familiars.$get()),
    /**
     * Resolves to the new Familiar's ID. Without `capabilities`, it uses the
     * workspace's default tools.
     */
    create: async (
      identity: FamiliarIdentity & { capabilities?: CapabilitiesChange },
    ): Promise<number> =>
      (
        (await read(api.familiars.$post({ json: identity }))) as {
          id: number
        }
      ).id,
    /** A `null` persona, avatar or model returns it to the default. */
    update: (familiar: number, change: FamiliarChange) =>
      succeed(
        api.familiars[':familiar'].$patch({
          param: { familiar: String(familiar) },
          json: change,
        }),
      ),
    /**
     * Removes a Familiar: stops its work and retires its configuration and
     * memory. Rooms keep its history; its DMs close to new messages.
     */
    remove: (familiar: number) =>
      succeed(
        api.familiars[':familiar'].$delete({
          param: { familiar: String(familiar) },
        }),
      ),
    /** The signed-in person's DM with a Familiar, created if new: its room ID. */
    dm: async (familiar: number): Promise<number> =>
      (
        await read(
          api.familiars[':familiar'].dm.$post({
            param: { familiar: String(familiar) },
          }),
        )
      ).room,
  },
  /** URLs other apps call to tell Familiars what happened. */
  webhooks: {
    list: (): Promise<WebhookView[]> => read(api.monitors.webhooks.$get()),
    /** Switched off for every Familiar until `use`. */
    add: (name: string): Promise<Webhook> =>
      read(api.monitors.webhooks.$post({ json: { name } })),
    /** Ends the monitors that read it. */
    remove: (id: string) =>
      succeed(api.monitors.webhooks[':id'].$delete({ param: { id } })),
    /** Its latest value about each subject, newest first. */
    values: (id: string): Promise<LatestValue[]> =>
      read(api.monitors.webhooks[':id'].values.$get({ param: { id } })),
    /** Switches it on or off for one Familiar; off ends its monitors on it. */
    use: (familiar: number, id: string, on: boolean) =>
      succeed(
        api.familiars[':familiar'].webhooks[':id'].$put({
          param: { familiar: String(familiar), id },
          json: { on },
        }),
      ),
  },
  /** What Familiars watch for, to tell people with a notice. */
  monitors: {
    list: (familiar: number): Promise<MonitorView[]> =>
      read(
        api.familiars[':familiar'].monitors.$get({
          param: { familiar: String(familiar) },
        }),
      ),
    /** Stops watching: the monitor is gone, and its notices stay. */
    remove: (familiar: number, monitor: string) =>
      succeed(
        api.familiars[':familiar'].monitors[':id'].$delete({
          param: { familiar: String(familiar), id: monitor },
        }),
      ),
    /**
     * One step down in proactivity, with the level it was for undo; at
     * quiet, nothing changes and the answer says to ask whether to stop.
     */
    seeLess: (familiar: number, monitor: string): Promise<SeeLess> =>
      read(
        api.familiars[':familiar'].monitors[':id']['see-less'].$post({
          param: { familiar: String(familiar), id: monitor },
        }),
      ),
    /** Sets its proactivity, such as undoing See less. */
    setProactivity: (
      familiar: number,
      monitor: string,
      proactivity: Proactivity,
    ) =>
      succeed(
        api.familiars[':familiar'].monitors[':id'].proactivity.$put({
          param: { familiar: String(familiar), id: monitor },
          json: { proactivity },
        }),
      ),
  },
  /**
   * The plugins and MCP connections a new Familiar uses by default, and the
   * models every Familiar runs on unless it chooses its own.
   */
  defaults: {
    /**
     * The default models, every model a Familiar may choose from, and the
     * decision models the workspace may choose.
     */
    models: (): Promise<
      ModelDefaults & {
        options: ModelOption[]
        decisionOptions: DecisionOption[]
      }
    > => read(api.defaults.models.$get()),
    /** Each model given replaces that job's default. */
    setModels: (change: ModelDefaultsChange) =>
      succeed(api.defaults.models.$put({ json: change })),
    capabilities: (): Promise<FamiliarCapabilities> =>
      read(api.defaults.capabilities.$get()),
    /** Each list given replaces that kind's defaults. */
    setCapabilities: (change: CapabilitiesChange) =>
      succeed(api.defaults.capabilities.$put({ json: change })),
  },
  /** What Familiars' model calls cost. */
  usage: {
    /**
     * The last `days` days (1, 7, 30 or 90 in the web), by the day in the
     * workspace's time zone or by the hour for one, with lifetime totals.
     */
    summary: (days: number): Promise<UsageSummary> =>
      read(api.usage.summary.$get({ query: { days: String(days) } })),
    /** Calls before `before`, or the newest, newest first; `next` continues. */
    requests: (
      query: { before?: number; limit?: number } = {},
    ): Promise<UsagePage> =>
      read(
        api.usage.requests.$get({
          query: query as { before?: UsagePage['next']; limit?: number },
        }),
      ),
  },
  rooms: {
    /** Every named room and the signed-in person's own DMs. */
    list: (): Promise<RoomSummary[]> => read(api.rooms.$get()),
    /** Resolves to the new room's ID. */
    create: async (setup: RoomSetup): Promise<number> =>
      ((await read(api.rooms.$post({ json: setup }))) as { id: number }).id,
    update: (room: number, change: RoomChange) =>
      succeed(
        api.rooms[':room'].$patch({
          param: { room: String(room) },
          json: change,
        }),
      ),
    /** Hides a named room and closes it, keeping its history. */
    archive: (room: number) =>
      succeed(api.rooms[':room'].$delete({ param: { room: String(room) } })),
    /** Lists a named room and opens it to messages again. */
    unarchive: (room: number) =>
      succeed(
        api.rooms[':room'].$patch({
          param: { room: String(room) },
          json: { archived: false },
        }),
      ),
  },
})

/** What one Familiar does: its memory, schedules, model and capabilities. */
export const familiarCommands = (api: Api, id: number) => {
  const familiar = api.familiars[':familiar']
  const param = { familiar: String(id) }
  return {
    memory: {
      /** The memory section of the prompt, exactly as the model sees it now. */
      section: async (): Promise<string> =>
        (await read(familiar.memory.section.$get({ param }))).text,
      /** A subject's page: its profile and notes. */
      page: (subject: string): Promise<PageState> =>
        read(
          familiar.memory.pages[':subject'].$get({
            param: { ...param, subject },
          }),
        ),
      /** A month's journal lines, `YYYY-MM`, in the order they were filed. */
      journal: async (month: string): Promise<JournalLine[]> =>
        (
          await read(
            familiar.memory.journal[':month'].$get({
              param: { ...param, month },
            }),
          )
        ).lines,
      /** Forgets a note. */
      forget: (note: string) =>
        succeed(
          familiar.memory.notes[':note'].forget.$post({
            param: { ...param, note },
          }),
        ),
    },
    schedules: {
      cancel: (schedule: string) =>
        succeed(
          familiar.schedules[':id'].$delete({
            param: { ...param, id: schedule },
          }),
        ),
      /**
       * Stops a schedule running until resumed; its `next` still shows when
       * it would. A one-off whose time passes runs, late, once resumed.
       */
      pause: (schedule: string) =>
        succeed(
          familiar.schedules[':id'].pause.$post({
            param: { ...param, id: schedule },
          }),
        ),
      resume: (schedule: string) =>
        succeed(
          familiar.schedules[':id'].resume.$post({
            param: { ...param, id: schedule },
          }),
        ),
    },
    model: {
      options: (): Promise<ModelOption[]> =>
        read(familiar.model.options.$get({ param })),
      /** Its own model, instead of the default; `update` returns it. */
      set: (model: ModelRef) =>
        succeed(familiar.model.$put({ param, json: model })),
      setThinkingLevel: (level: ModelThinkingLevel) =>
        succeed(
          familiar.model['thinking-level'].$put({ param, json: { level } }),
        ),
    },
    /** Which of the workspace's plugins and MCP connections it uses. */
    capabilities: {
      get: (): Promise<FamiliarCapabilities> =>
        read(familiar.capabilities.$get({ param })),
      /** Each list given replaces what it uses of that kind. */
      set: (change: CapabilitiesChange) =>
        succeed(familiar.capabilities.$put({ param, json: change })),
      /** Estimated tokens its tools add to every request now. */
      tokens: async (): Promise<number> =>
        (await read(familiar['tool-tokens'].$get({ param }))).tokens,
    },
    /**
     * What fills its context now, in estimated tokens, beside its newest
     * request's measured input and where its model compacts.
     */
    context: (): Promise<ContextUse> => read(familiar.context.$get({ param })),
  }
}

/**
 * What one room does: posting, uploading images and files, Stop and paging back.
 * `baseUrl` is where the API is mounted, and `fetch` the host's own, if it
 * gave one, for what Hono's client doesn't make: uploads and image URLs.
 */
export const roomCommands = (
  api: Api,
  id: number,
  baseUrl: string,
  fetch?: typeof globalThis.fetch,
) => {
  const room = api.rooms[':room']
  const param = { room: String(id) }
  const images = `${baseUrl}/rooms/${id}/images`
  const files = `${baseUrl}/rooms/${id}/files`
  return {
    /**
     * Posts a message as the signed-in person, addressing whoever
     * `mentions` picks (see `composeMessage`), with any `images` and
     * `files`, by the IDs `uploadImage` and `uploadFile` gave them. `text`
     * may be empty when it has either.
     * Resolves to its `entry`, the ID it's committed as. A retry that
     * passes the first attempt's `requestId` posts it once, and resolves to
     * the same entry.
     */
    send: (
      text: string,
      {
        mentions,
        images,
        files,
        requestId = createRequestId(),
      }: {
        mentions?: Mention[]
        images?: readonly string[]
        files?: readonly string[]
        requestId?: string
      } = {},
    ) =>
      read(
        room.messages.$post({
          param,
          json: {
            text,
            requestId,
            ...(mentions?.length && { mentions }),
            ...(images?.length && { images: [...images] }),
            ...(files?.length && { files: [...files] }),
          },
        }),
      ),
    /**
     * Uploads an image for a message to carry; the server prepares it.
     * Rejects with an UploadError, whose `code` says why the server
     * refused it, if it did. Reports progress unless the host gave `fetch`.
     */
    uploadImage: (blob: Blob, options?: UploadOptions) =>
      upload<ImageRef>(images, blob, fetch, options),
    /**
     * Uploads a file for a message to carry, for Familiars to collect.
     * Rejects and reports progress as `uploadImage`.
     */
    uploadFile: (name: string, blob: Blob, options?: UploadOptions) =>
      upload<FileRef>(
        `${files}?name=${encodeURIComponent(name)}`,
        blob,
        fetch,
        options,
      ),
    /** Where a stored image loads from, as for an `<img>`. */
    imageUrl: (image: string) => `${images}/${image}`,
    /**
     * Where a message or reply's file downloads from. It answers 404 once
     * the host no longer keeps it, which a HEAD request finds out first.
     */
    fileUrl: (file: string) => `${files}/${encodeURIComponent(file)}`,
    /**
     * Posts a note: context the room's Familiars see on their next turn,
     * which no one replies to. Resolves and retries as `send`.
     */
    note: (
      text: string,
      { requestId = createRequestId() }: { requestId?: string } = {},
    ) => read(room.notes.$post({ param, json: { text, requestId } })),
    /**
     * Tries a failed reply's turn again, by the failed reply's entry ID;
     * asking twice starts it once.
     */
    retry: (reply: number) =>
      succeed(room.retry.$post({ param, json: { reply } })),
    /** Stops every turn in the room; its background jobs carry on. */
    stop: () => succeed(room.stop.$post({ param })),
    /** Stops one of the room's background jobs, by its ID. */
    stopJob: (job: number) =>
      succeed(
        room.jobs[':job'].stop.$post({ param: { ...param, job: String(job) } }),
      ),
    /**
     * Answers a question a reply here is waiting on. Rejects when it's no
     * longer waiting, such as when someone else answered it first.
     */
    answer: (question: Question, answer: Answer) =>
      succeed(
        api.familiars[':familiar'].questions[':question'].$post({
          param: {
            familiar: String(question.familiar),
            question: question.id,
          },
          json: answer,
        }),
      ),
    /**
     * Marks the room read by the signed-in person up to `entry`, the newest
     * they've seen; never back from where it was.
     */
    read: (entry: number) =>
      succeed(room.read.$post({ param, json: { entry } })),
    /**
     * Runs a Familiar's connection tools for the signed-in person, with no
     * model, such as from a button. Each run happens once; nothing retries.
     */
    tools: {
      /**
       * Runs `tool` for `familiar`, recorded in the room. Resolves to `ask`
       * when the owner wants it approved: show the person the call, then
       * run it again with `approved`. For a notice's action or a
       * card's control, `from` names it, so the run isn't also listed.
       */
      run: (
        familiar: number,
        call: {
          tool: string
          args: JsonObject
          approved?: boolean
          from?: { notice: number; action: number } | { card: string }
        },
      ): Promise<ToolRun> =>
        read(
          room.tools.run.$post({
            param,
            json: {
              familiar,
              ...call,
              // Core brands the notice's entry ID.
              from: call.from as RunOrigin | undefined,
              requestId: createRequestId(),
            },
          }),
        ),
      /** A read-only tool's text, for `familiar`; never recorded. */
      read: (
        familiar: number,
        call: { tool: string; args: JsonObject },
      ): Promise<ToolRead> =>
        read(room.tools.read.$post({ param, json: { familiar, ...call } })),
    },
    /** A page of the room's entries: Pi's entry loader, over HTTP. */
    history: (query: HistoryQuery, limit: number) =>
      read(room.history.$get({ param, query: { ...query, limit } })),
  }
}

/** The server's own message when it sends one, such as why a server was refused. */
const failed = async (response: Response) => {
  const body = await response.json().catch(() => undefined)
  return new Error(
    typeof body?.error === 'string'
      ? body.error
      : `${response.url} failed: ${response.status} ${response.statusText}`,
  )
}

/**
 * A request ID for `send` or `note`: 32 random hex characters. Made once
 * per message, so each retry of it can pass the same one. getRandomValues,
 * unlike randomUUID, works outside secure contexts, such as plain HTTP LAN
 * and tailnet previews.
 */
export const createRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

export type FetchHistory = ReturnType<typeof roomCommands>['history']
