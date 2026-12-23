import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness, Registry, Tx } from '@earendil-works/pi-durable'
import {
  ConnectionError,
  type Connection,
  type ConnectionsApi,
  type ConnectionsSource,
  type PluginFetch,
  type SecretStore,
} from '../connections/index.ts'
import {
  overridesOf,
  removeToolSettings,
  ToolSettingsDocument,
  updateToolSettings,
} from '../connections/tool-settings.ts'
import type { QuestionsApi } from '../questions/index.ts'
import {
  mcpExtensionName,
  openConnection,
  type McpChoices,
  type McpInvocation,
} from './connection.ts'
import type { ResourceRead, SubscribableResource } from './subscriptions.ts'
import { unavailableTools } from './unavailable.ts'
import {
  allowsUpdates,
  keepsToken,
  McpListings,
  McpServers,
  parseMode,
  parseServer,
  parseTransport,
  tokenDeclaration,
  type McpApi,
  type McpListing,
  type McpServer,
  type McpStdioFactory,
} from './servers.ts'

/**
 * The owner's choices for server `name`, as committed. Every write to them
 * is an edit here, which hands them to the connection once committed.
 */
async function choicesOf(tx: Tx, name: string): Promise<McpChoices> {
  const server = (await tx.doc(McpServers)).servers.find(
    (saved) => saved.name === name,
  )
  return {
    ...(server?.mode && { mode: server.mode }),
    settings: overridesOf(await tx.doc(ToolSettingsDocument), {
      kind: 'mcp',
      name,
    }),
  }
}

/**
 * A longer listing isn't kept for the next open: a Cloudflare Durable Object
 * can't store a value over 2 MB, and a failed write closes the workspace.
 */
const MAX_LISTING_CHARS = 500_000

/** One resource on a connection. */
export type ResourceRef = { connection: string; uri: string }

/**
 * Subscriptions to servers' resources, for every connection. What's wanted
 * outlives each connection, so the next one subscribes to the same.
 */
export type McpResources = {
  /**
   * Hears `resource`'s reads, and why it's unknown when it is, until the
   * returned function is called: the server is subscribed to while anyone
   * listens, through each connection to it. Listeners share one
   * subscription, and a later one first hears the latest read.
   */
  subscribe(
    resource: ResourceRef,
    listener: (read: ResourceRead) => void,
  ): () => void
  /**
   * Reads it once: failed while its server isn't connected; `unavailable`
   * if there's no such server, or it's connected but can't subscribe.
   */
  read(
    resource: ResourceRef,
  ): Promise<ResourceRead | { outcome: 'unavailable' }>
  /** The resources `connection` lets clients subscribe to now. */
  list(connection: string): Promise<SubscribableResource[]>
}

/** Owns saved declarations and serializes owner edits, never network startup. */
export async function createMcp(
  harness: Harness,
  registry: Registry,
  options: {
    fetch?: PluginFetch
    secrets?: SecretStore
    stdio?: McpStdioFactory
    questions?: Pick<QuestionsApi, 'ask'>
    monitorCount(name: string): number
    /** A tool that may change things on this server was called. */
    changing?(server: string): void
    /** Remove dependent monitors in the same commit as losing their source. */
    commitRemoval<T>(
      source: { connection: string } | { updates: string; confirmed: number },
      remove: (tx: Tx) => Promise<T>,
    ): Promise<T>
  },
) {
  const entries = new Map<string, ReturnType<typeof openConnection>>()
  /**
   * What's wanted of each server's resources: who listens, by server and
   * URI, and the latest read. Listeners are written only by
   * `resources.subscribe` and what it returns.
   */
  const wanted = new Map<
    string,
    Map<
      string,
      { listeners: Set<(read: ResourceRead) => void>; latest?: ResourceRead }
    >
  >()
  const lifetime = new AbortController()
  // Only owner edits serialize. Servers connect independently in the background.
  let edits = Promise.resolve()
  const edit = <T>(run: () => Promise<T>) => {
    const next = edits.then(() => {
      lifetime.signal.throwIfAborted()
      return run()
    })
    edits = next.then(
      () => {},
      () => {},
    )
    return next
  }
  const get = (name: string) => {
    const entry = entries.get(name)
    if (!entry) {
      throw new ConnectionError(`No MCP server ${name}.`)
    }
    return entry
  }
  const start = (
    server: McpServer,
    choices: McpChoices,
    known?: McpListing,
  ) => {
    const entry = openConnection(server, choices, known, registry, {
      ...options,
      listed: (listing) => {
        const fits = JSON.stringify(listing).length <= MAX_LISTING_CHARS
        void harness
          .commit(async (tx) => {
            const kept = await tx.doc(McpListings, server.name, null)
            if (fits) {
              kept.listing = listing
            } else {
              delete kept.listing
            }
          }, BACKGROUND_CONTEXT)
          .catch(() => {}) // closing: the next connection lists it again
      },
      resources: {
        wanted: () => new Set(wanted.get(server.name)?.keys()),
        deliver: (uri, read) => {
          const resource = wanted.get(server.name)?.get(uri)
          if (resource) {
            resource.latest = read
            for (const hear of [...resource.listeners]) {
              hear(read)
            }
          }
        },
      },
      changing: () => options.changing?.(server.name),
      expired: () => {
        void edit(async () => {
          if (entries.get(server.name) === entry) {
            await reconnect(server.name)
          }
        }).catch(() => {})
      },
    })
    entries.set(server.name, entry)
  }
  const committedChoices = (name: string) =>
    harness.commit((tx) => choicesOf(tx, name), BACKGROUND_CONTEXT)
  const reconnect = async (name: string) => {
    const entry = get(name)
    await entry.close()
    start(entry.server, await committedChoices(name), entry.listing())
  }
  const api: McpApi = {
    monitorCount: options.monitorCount,
    add: (input) =>
      edit(async () => {
        const server = parseServer(input)
        if (server.transport.type === 'http') {
          server.transport.listenForUpdates ??= false
        }
        if (entries.has(server.name)) {
          throw new ConnectionError(`MCP server ${server.name} already exists.`)
        }
        // A secret store can outlive the conversation that declared this name.
        await options.secrets?.delete(
          { kind: 'mcp', name: server.name },
          'token',
        )
        const choices = await harness.commit(async (tx) => {
          const doc = await tx.doc(McpServers)
          doc.servers.push(server)
          return choicesOf(tx, server.name)
        }, BACKGROUND_CONTEXT)
        start(server, choices)
      }),
    remove: (name) =>
      edit(async () => {
        const entry = get(name)
        await entry.close()
        await options.secrets?.delete({ kind: 'mcp', name }, 'token')
        const remove = async (tx: Tx) => {
          const doc = await tx.doc(McpServers)
          await removeToolSettings(tx, { kind: 'mcp', name })
          await tx.retireDoc(McpListings, name)
          doc.servers = doc.servers.filter((server) => server.name !== name)
        }
        await options.commitRemoval({ connection: name }, remove)
        entries.delete(name)
        registry.uninstall({ name: mcpExtensionName(name) })
      }),
    reconnect: (name) => edit(() => reconnect(name)),
    setListenForUpdates: (name, enabled, confirmed = 0) =>
      edit(async () => {
        const entry = get(name)
        const save = async (tx: Tx) => {
          const { servers } = await tx.doc(McpServers)
          const server = servers.find((saved) => saved.name === name)!
          if (server.transport.type !== 'http') {
            throw new ConnectionError(
              'Only HTTP servers can listen for live updates.',
            )
          }
          server.transport.listenForUpdates = enabled
          return {
            server: parseServer(server),
            choices: await choicesOf(tx, name),
          }
        }
        const { server, choices } = enabled
          ? await harness.commit(save, BACKGROUND_CONTEXT)
          : await options.commitRemoval({ updates: name, confirmed }, save)
        await entry.close()
        start(server, choices, entry.listing())
      }),
    setTransport: (name, input) =>
      edit(async () => {
        const entry = get(name)
        const previous = entry.server.transport
        const transport = parseTransport(input)
        if (transport.type === 'http') {
          // Only setListenForUpdates changes this: it guards the monitors.
          transport.listenForUpdates = allowsUpdates(previous)
        }
        // First, so a failure never leaves the token with a new address.
        if (!keepsToken(previous, transport)) {
          await options.secrets?.delete({ kind: 'mcp', name }, 'token')
        }
        const { server, choices } = await harness.commit(async (tx) => {
          const { servers } = await tx.doc(McpServers)
          const server = servers.find((saved) => saved.name === name)!
          server.transport = transport
          return {
            server: parseServer(server),
            choices: await choicesOf(tx, name),
          }
        }, BACKGROUND_CONTEXT)
        await entry.close()
        start(server, choices, entry.listing())
      }),
    setMode: (name, mode) =>
      edit(async () => {
        const entry = get(name)
        const chosen = parseMode(mode)
        entry.configure(
          await harness.commit(async (tx) => {
            const saved = (await tx.doc(McpServers)).servers.find(
              (server) => server.name === name,
            )!
            if (chosen === null) {
              delete saved.mode
            } else {
              saved.mode = chosen
            }
            return choicesOf(tx, name)
          }, BACKGROUND_CONTEXT),
        )
      }),
  }
  const changeSecret = (
    connection: Connection,
    secret: string,
    write: () => Promise<void>,
  ) =>
    edit(async () => {
      const entry = get(connection.name)
      if (
        connection.kind !== 'mcp' ||
        secret !== 'token' ||
        entry.server.transport.type !== 'http' ||
        entry.server.transport.auth.type !== 'bearer'
      ) {
        throw new ConnectionError(
          `MCP server ${connection.name} has no secret ${secret}.`,
        )
      }
      await entry.close()
      try {
        await write()
      } finally {
        start(
          entry.server,
          await committedChoices(connection.name),
          entry.listing(),
        )
      }
    })
  const connections: ConnectionsSource &
    Pick<ConnectionsApi, 'updateToolSettings'> = {
    updateToolSettings: (connection, tool, change) =>
      edit(async () => {
        const entry = get(connection.name)
        entry.configure(
          await harness.commit(async (tx) => {
            await updateToolSettings(tx, connection, tool, change)
            return choicesOf(tx, connection.name)
          }, BACKGROUND_CONTEXT),
        )
      }),
    list: () =>
      Promise.all(
        [...entries.values()].map(async (entry) => {
          const info = entry.info()
          if (
            info.transport.type === 'http' &&
            info.transport.auth.type === 'bearer'
          ) {
            info.secrets = [
              {
                name: 'token',
                label: 'Bearer token',
                origin: tokenDeclaration(info.transport).sendAs.origin,
                set: Boolean(
                  await options.secrets?.get(
                    { kind: 'mcp', name: info.name },
                    'token',
                  ),
                ),
              },
            ]
          }
          return info
        }),
      ),
    // allConnections has checked the value and that there is a store.
    setSecret: (connection, secret, value) =>
      changeSecret(connection, secret, async () => {
        await options.secrets?.set(connection, secret, value)
      }),
    deleteSecret: (connection, secret) =>
      changeSecret(connection, secret, async () => {
        await options.secrets?.delete(connection, secret)
      }),
  }
  const saved = await harness.commit(
    async (tx) =>
      Promise.all(
        (await tx.doc(McpServers)).servers.map(async (server) => ({
          server: parseServer(server),
          choices: await choicesOf(tx, server.name),
        })),
      ),
    BACKGROUND_CONTEXT,
  )
  for (const { server, choices } of saved) {
    const known = await harness.snapshot(
      McpListings,
      server.name,
      BACKGROUND_CONTEXT,
    )
    start(server, choices, known?.listing)
  }
  const resources: McpResources = {
    subscribe: ({ connection, uri }, listener) => {
      const uris: NonNullable<ReturnType<typeof wanted.get>> =
        wanted.get(connection) ?? new Map()
      wanted.set(connection, uris)
      const resource = uris.get(uri) ?? { listeners: new Set() }
      const first = resource.listeners.size === 0
      uris.set(uri, resource)
      // Each registration owns its unsubscribe, even if a callback is reused.
      let listening = true
      const hear = (read: ResourceRead) => {
        if (listening) {
          listener(read)
        }
      }
      resource.listeners.add(hear)
      if (first) {
        entries.get(connection)?.resubscribe()
      } else if (resource.latest) {
        // After this returns, as a first listener's reads come.
        queueMicrotask(() => hear(resource.latest!))
      }
      return () => {
        listening = false
        if (!resource.listeners.delete(hear) || resource.listeners.size) {
          return
        }
        uris.delete(uri)
        if (uris.size === 0) {
          wanted.delete(connection)
        }
        entries.get(connection)?.resubscribe()
      }
    },
    read: async ({ connection, uri }) =>
      (await entries.get(connection)?.readResource(uri)) ?? {
        outcome: 'unavailable',
      },
    list: async (connection) =>
      (await entries.get(connection)?.listResources()) ?? [],
  }
  return {
    api,
    connections,
    resources,
    /** Answers calls to MCP tool names that aren't there (see unavailable.ts). */
    extension: unavailableTools(registry, () => [...entries.keys()]),
    /** Every configured server's name, connected or not. */
    names: () => [...entries.keys()],
    /**
     * Calls a tool directly, outside Pi: once, with no task or replay, as a
     * person's run does. Throws for a server that isn't configured.
     */
    call: (input: McpInvocation & { server: string }) =>
      get(input.server).call(input, BACKGROUND_CONTEXT),
    close: async () => {
      lifetime.abort()
      await edits
      await Promise.all([...entries.values()].map((entry) => entry.close()))
    },
  }
}
