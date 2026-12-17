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
  openConnection,
  type McpChoices,
  type McpInvocation,
} from './connection.ts'
import { unavailableTools } from './unavailable.ts'
import {
  McpServers,
  parseMode,
  parseServer,
  tokenDeclaration,
  type McpApi,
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

/** Owns saved declarations and serializes owner edits, never network startup. */
export async function createMcp(
  harness: Harness,
  registry: Registry,
  options: {
    fetch?: PluginFetch
    secrets?: SecretStore
    stdio?: McpStdioFactory
    questions?: Pick<QuestionsApi, 'ask'>
  },
) {
  const entries = new Map<string, ReturnType<typeof openConnection>>()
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
  const start = (server: McpServer, choices: McpChoices) => {
    const entry = openConnection(server, choices, registry, {
      ...options,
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
    start(entry.server, await committedChoices(name))
  }
  const api: McpApi = {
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
        await harness.commit(async (tx) => {
          const doc = await tx.doc(McpServers)
          await removeToolSettings(tx, { kind: 'mcp', name })
          doc.servers = doc.servers.filter((server) => server.name !== name)
        }, BACKGROUND_CONTEXT)
        entries.delete(name)
      }),
    reconnect: (name) => edit(() => reconnect(name)),
    setListenForUpdates: (name, enabled) =>
      edit(async () => {
        const entry = get(name)
        if (entry.server.transport.type !== 'http') {
          throw new ConnectionError(
            'Only HTTP servers can listen for live updates.',
          )
        }
        const server = {
          ...entry.server,
          transport: { ...entry.server.transport, listenForUpdates: enabled },
        }
        const choices = await harness.commit(async (tx) => {
          const doc = await tx.doc(McpServers)
          const index = doc.servers.findIndex((saved) => saved.name === name)
          doc.servers[index] = server
          return choicesOf(tx, name)
        }, BACKGROUND_CONTEXT)
        await entry.close()
        start(server, choices)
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
        start(entry.server, await committedChoices(connection.name))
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
  saved.forEach(({ server, choices }) => start(server, choices))
  return {
    api,
    connections,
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
