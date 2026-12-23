import {
  BACKGROUND_CONTEXT,
  type Context,
  withAbortSignal,
} from '@earendil-works/chord/context'
import type {
  ConversationId,
  Extension,
  JsonObject,
  Registry,
  ToolExecutionResult,
} from '@earendil-works/pi-durable'
import {
  Client,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type Tool,
  type ToolAnnotations,
  type Transport,
} from '@modelcontextprotocol/client'
import type {
  ListedConnection,
  PluginFetch,
  SecretStore,
} from '../connections/index.ts'
import { settingsOf, type ToolOverrides } from '../connections/tool-settings.ts'
import { parseForm, type QuestionsApi } from '../questions/index.ts'
import { idleDeadline, type IdleDeadline } from './deadline.ts'
import { httpTransport } from './http-transport.ts'
import {
  allowsUpdates,
  AUTO_CODE_TOKENS,
  type McpListing,
  type McpMode,
  type McpServer,
  type McpTool,
  type McpStdioFactory,
  type McpStatus,
} from './servers.ts'
import { declarationTokens, defineTool } from '../tools.ts'
import {
  openPeriod,
  type Period,
  type ServerResources,
} from './subscriptions.ts'
import { toolResult } from './tool-result.ts'

/** One call of a server tool, by a model or a person's run. */
export type McpInvocation = {
  /** The server's own name for the tool. */
  name: string
  args: JsonObject
  /** Where it was made: a Familiar's chat for a person's run. */
  conversation: ConversationId
  callId: string
  /** The tool's name as the model sees it. */
  tool: string
}

const TIMEOUT_MS = 15_000
/** How long a local server has to answer the protocol probe (see below). */
const STDIO_PROBE_MS = 3_000
/** How long a call may go without the server answering or reporting progress. */
const CALL_IDLE_MS = 60_000
/**
 * The SDK's own limit on a call, which can't pause while the person
 * answers a question, so only `CALL_IDLE_MS` applies in practice.
 */
const CALL_MAX_MS = 24 * 60 * 60_000

const MCP_EXTENSION = 'familiar.mcp.'

/** The extension a server's tools are installed as, once for every Familiar. */
export const mcpExtensionName = (server: string) => `${MCP_EXTENSION}${server}`

/** The server whose tools `extension` installs, if it's a server's. */
export const mcpServerOf = (extension: string) =>
  extension.startsWith(MCP_EXTENSION)
    ? extension.slice(MCP_EXTENSION.length)
    : undefined

/** What the model calls a server's tool. */
export const mcpToolName = (server: string, tool: string) =>
  `mcp__${server}__${tool}`

/** The server an MCP tool's name says it's from, or undefined for another tool. */
export const mcpServerOfTool = (name: string) =>
  /^mcp__([a-z][a-z0-9-]*)__/.exec(name)?.[1]

/** The owner's choices for a server, from the documents that keep them. */
export type McpChoices = {
  mode?: McpMode
  settings: ToolOverrides
}

/** The owner's mode, or code mode for a server heavier than `AUTO_CODE_TOKENS`. */
export const effectiveModeOf = (
  mode: McpMode | undefined,
  weight: number,
): McpMode => mode ?? (weight > AUTO_CODE_TOKENS ? 'code' : 'eager')

/**
 * A server's extension, a function of its tools and the owner's choices
 * only: turned-off tools are left out, and the rest are plain tools (eager)
 * or callable only from scripts under the server's namespace (code). Also
 * returns what decided the mode.
 */
export function mcpExtension(
  server: string,
  tools: readonly McpTool[],
  choices: McpChoices,
  call: (
    invocation: McpInvocation,
    context: Context,
  ) => Promise<ToolExecutionResult>,
  instructions?: string,
) {
  const declared = tools
    .filter(
      (tool) =>
        settingsOf(choices.settings, tool.name, tool.annotations).enabled,
    )
    .map((tool) => {
      const name = mcpToolName(server, tool.name)
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
        throw new Error(`Unsupported MCP tool name: ${name}`)
      }
      return {
        own: tool.name,
        name,
        description: withHints(tool.description ?? tool.name, tool.annotations),
        parameters: tool.inputSchema,
        annotations: tool.annotations,
      }
    })
  const weight = declarationTokens(declared)
  const effectiveMode = effectiveModeOf(choices.mode, weight)
  const code = effectiveMode === 'code'
  const extension: Extension = {
    name: mcpExtensionName(server),
    ...(code && {
      namespace: {
        name: server,
        description: namespaceLine(server, declared, instructions),
        ...(instructions?.trim() && { instructions: instructions.trim() }),
      },
    }),
    tools: declared.map(({ own, annotations, ...tool }) =>
      defineTool({
        ...tool,
        ...(code && { callers: ['tools'] as const }),
        replay: 'unsafe',
        ...(annotations && { annotations }),
        execute: (args, api, context) =>
          call(
            {
              name: own,
              args: args as JsonObject,
              conversation: api.conversationId,
              callId: api.callId,
              tool: tool.name,
            },
            context,
          ),
      }),
    ),
  }
  return { extension, weight, effectiveMode }
}

/**
 * A code-mode server's line in the `codemode` section: what its server says
 * it's for, if anything, then the prefix and every tool's own name.
 */
function namespaceLine(
  server: string,
  tools: readonly { own: string }[],
  instructions: string | undefined,
) {
  const purpose = instructions?.trim().split('\n')[0]?.trim()
  const names = `Tools tools.${mcpToolName(server, '<name>')}: ${tools.map(({ own }) => own).join(', ')}`
  return purpose ? `${purpose} ${names}` : names
}

/** What Familiar uses of a server's tools and instructions. */
const listingOf = (
  tools: readonly Tool[],
  instructions: string | undefined,
): McpListing => ({
  tools: tools.map(({ name, description, inputSchema, annotations }) => ({
    name,
    ...(description !== undefined && { description }),
    inputSchema: inputSchema as JsonObject,
    ...(annotations && { annotations }),
  })),
  instructions: instructions ?? null,
})

/**
 * One server's connection: its client, its status and its tools in the
 * registry, until closed. A closed connection changes nothing, whatever is
 * still finishing.
 *
 * The tools are in the registry from the start, as `known` last listed them,
 * and stay as the connection comes and goes: a call waits for it, or fails
 * with why there's none. Only removing the server takes them out.
 */
export function openConnection(
  server: McpServer,
  initial: McpChoices,
  /** What an earlier connection listed, if any did. */
  known: McpListing | undefined,
  registry: Registry,
  options: {
    fetch?: PluginFetch
    secrets?: SecretStore
    stdio?: McpStdioFactory
    /** Where a server's questions for the person go; without it, it can't ask. */
    questions?: Pick<QuestionsApi, 'ask'>
    /** What's wanted of this server's resources: the connection subscribes to it. */
    resources: ServerResources
    /** The server listed something other than what was known. */
    listed(listing: McpListing): void
    /** A tool not declared read-only was called, whatever came of it. */
    changing?(): void
    /** The server forgot its session; the owner of connections replaces this one. */
    expired(): void
  },
) {
  const closing = new AbortController()
  const { signal } = closing
  // What the connection knows: its status and what the server last listed,
  // written only here, and the owner's choices, written only by `configure`.
  // The registry's extension and `info()` are derived from them.
  let status: McpStatus = { type: 'connecting' }
  let listing = known
  let choices = initial
  // The turned-on tools' weight, as last installed.
  let weight = 0
  // Only reconcile opens or ends subscriptions, while the connection
  // can receive resource updates.
  let period: Period | undefined
  const updates = allowsUpdates(server.transport)
  // Legacy HTTP delivers changes on a standalone GET. A server may decline
  // that stream with 405 even if it accepts resources/subscribe.
  let legacyStream = false
  /**
   * Brings resource subscriptions in step with the status and what's
   * wanted: while connected, the period's lifetimes; otherwise every
   * wanted URI is unknown, with the status's reason (again, for one wanted
   * since, which is harmless). On every status change and every change to
   * what's wanted.
   */
  const reconcile = () => {
    if (signal.aborted) {
      return
    }
    if (
      status.type === 'connected' &&
      updates &&
      client.getServerCapabilities()?.resources?.subscribe &&
      (server.transport.type === 'stdio' ||
        client.getProtocolEra() === 'modern' ||
        legacyStream)
    ) {
      period ??= openPeriod(client, options.resources)
      period.reconcile()
      return
    }
    period?.end()
    period = undefined
    // Still connecting: unknown, with nothing to say yet.
    if (status.type === 'connecting') {
      return
    }
    const message =
      status.type === 'connected'
        ? `${server.name} isn't providing live resource updates.`
        : describeStatus(server.name, status)
    for (const uri of options.resources.wanted()) {
      options.resources.deliver(uri, { outcome: 'failed', message })
    }
  }
  const update = (next: McpStatus) => {
    if (!signal.aborted) {
      status = next
      reconcile()
    }
  }
  const failed = (error: unknown) =>
    update(
      error instanceof SdkHttpError && error.status === 401
        ? { type: 'needs-auth' }
        : {
            type: 'failed',
            error: error instanceof Error ? error.message : String(error),
          },
    )

  const client = new Client(
    { name: 'familiar', version: '1.0.0' },
    {
      // Servers can ask the person mid-call, through Familiar's questions.
      capabilities: options.questions ? { elicitation: { form: {} } } : {},
      // A 2026 server asks between a call's requests, so nothing times out
      // while the person decides; older servers still connect as before.
      // A local process silent this long is an older one: the SDK starts
      // it afresh the old way rather than waiting out the connect timeout.
      versionNegotiation: {
        mode: 'auto',
        ...(server.transport.type === 'stdio' && {
          probe: { timeoutMs: STDIO_PROBE_MS },
        }),
      },
      listChanged: updates
        ? {
            tools: {
              onChanged: (error, changed) => {
                if (error) {
                  failed(error)
                  return
                }
                list(changed ?? [])
              },
            },
          }
        : undefined,
    },
  )

  client.setNotificationHandler(
    'notifications/resources/updated',
    ({ params: { uri } }) => period?.changed(uri),
  )

  // Calls in progress, newest last. MCP doesn't say which call a server's
  // question belongs to, so it's shown with the newest, and every call's
  // deadline waits while it's open.
  const calls: {
    conversation: ConversationId
    callId: string
    tool: string
    deadline: IdleDeadline
  }[] = []

  const { questions } = options
  if (questions) {
    client.setRequestHandler('elicitation/create', async (request, ctx) => {
      const call = calls.at(-1)
      if (!call || request.params.mode === 'url') {
        return { action: 'decline' }
      }
      const waiting = [...calls]
      waiting.forEach((active) => active.deadline.pause())
      try {
        const form =
          'requestedSchema' in request.params
            ? parseForm(request.params.requestedSchema)
            : undefined
        const answer = await questions.ask(
          {
            kind: 'elicitation',
            conversation: call.conversation,
            callId: call.callId,
            tool: call.tool,
            server: server.name,
            message: request.params.message,
            ...(form && { form }),
          },
          withAbortSignal(
            AbortSignal.any([ctx.mcpReq.signal, call.deadline.signal]),
            BACKGROUND_CONTEXT,
          ),
        )
        return answer.action === 'accept'
          ? { action: 'accept', content: answer.content ?? {} }
          : // Moved on: dismissed rather than refused.
            { action: answer.action === 'moved-on' ? 'cancel' : 'decline' }
      } catch {
        // Stopped, or the server gave up waiting.
        return { action: 'cancel' }
      } finally {
        waiting.forEach((active) => active.deadline.resume())
      }
    })
  }

  const invoke = async (input: McpInvocation, context: Context) => {
    signal.throwIfAborted()
    const callSignal = context.abortSignal
      ? AbortSignal.any([context.abortSignal, signal])
      : signal
    if (!connected) {
      await new Promise<void>((resolve, reject) => {
        callSignal.throwIfAborted()
        callSignal.addEventListener('abort', () => reject(callSignal.reason), {
          once: true,
        })
        void ready.then(resolve)
      })
      if (!connected) {
        throw new Error(describeStatus(server.name, status))
      }
    }
    const deadline = idleDeadline(CALL_IDLE_MS, callSignal)
    const call = {
      conversation: input.conversation,
      callId: input.callId,
      tool: input.tool,
      deadline,
    }
    calls.push(call)
    try {
      return toolResult(
        await client.callTool(
          {
            name: input.name,
            arguments: input.args,
          },
          {
            signal: deadline.signal,
            timeout: CALL_MAX_MS,
            onprogress: deadline.restart,
          },
        ),
      )
    } catch (error) {
      if (deadline.expired) {
        throw new Error(
          `${server.name} didn't answer for ${CALL_IDLE_MS / 1000}s.`,
          { cause: error },
        )
      }
      if (!context.abortSignal?.aborted && !signal.aborted) {
        if (error instanceof SdkHttpError && error.status === 401) {
          failed(error)
        } else if (error instanceof SdkHttpError && error.status === 404) {
          options.expired()
        }
      }
      throw error
    } finally {
      deadline.done()
      calls.splice(calls.indexOf(call), 1)
      const tool = listing?.tools.find(({ name }) => name === input.name)
      if (tool?.annotations?.readOnlyHint !== true) {
        options.changing?.()
      }
    }
  }

  // The registry's view of this server, derived from `listing` and `choices`
  // alone, so it's derived again whenever either changes.
  const install = (next: McpListing) => {
    const installed = mcpExtension(
      server.name,
      next.tools,
      choices,
      invoke,
      next.instructions ?? undefined,
    )
    registry.install(installed.extension)
    weight = installed.weight
    listing = next
  }

  /** Installs what's known already, if anything is. */
  const reinstall = () => {
    try {
      if (listing) {
        install(listing)
      }
    } catch (error) {
      failed(error)
    }
  }

  /** The server listed `tools`: it's connected, and these are now its tools. */
  const list = (tools: readonly Tool[]) => {
    if (signal.aborted) {
      return
    }
    const next = listingOf(tools, client.getInstructions())
    const changed = JSON.stringify(next) !== JSON.stringify(listing)
    try {
      install(next)
    } catch (error) {
      failed(error)
      return
    }
    if (changed) {
      options.listed(next)
    }
    update({ type: 'connected' })
  }

  const token = () =>
    options.secrets?.get({ kind: 'mcp', name: server.name }, 'token') ??
    Promise.resolve(undefined)

  const transportFor = (config: McpServer['transport']): Transport => {
    if (config.type === 'stdio') {
      if (!options.stdio) {
        throw new Error('This host has no MCP stdio transport.')
      }
      return options.stdio(config)
    }
    if (!options.fetch) {
      throw new Error('This host has no MCP HTTP transport.')
    }
    return httpTransport(
      config,
      options.fetch,
      async () => {
        const value = await token()
        if (!value) {
          throw new Error('MCP bearer token is missing.')
        }
        return value
      },
      signal,
      (open) => {
        legacyStream = open
        reconcile()
      },
    )
  }

  // Set while connected: calls wait for it, and only an open session is
  // ended on close.
  let connected: Transport | undefined
  reinstall()
  const ready = (async () => {
    const config = server.transport
    try {
      if (
        config.type === 'http' &&
        config.auth.type === 'bearer' &&
        !(await token())
      ) {
        update({ type: 'needs-auth' })
        return
      }
      signal.throwIfAborted()
      const transport = transportFor(config)
      await client.connect(transport, { timeout: TIMEOUT_MS, signal })
      const listed = await client.listTools(undefined, {
        timeout: TIMEOUT_MS,
        signal,
      })
      connected = transport
      list(listed.tools)
      // Only an established client reports closing; a failed start may
      // finish closing later.
      client.onclose = () => {
        if (!signal.aborted) {
          connected = undefined
          update({ type: 'disconnected' })
        }
      }
    } catch (error) {
      failed(error)
      await client.close()
    }
  })()

  return {
    server,
    info: (): Extract<ListedConnection, { kind: 'mcp' }> => {
      const { mode: _, ...saved } = server
      return structuredClone({
        ...saved,
        kind: 'mcp',
        title: server.name,
        secrets: [],
        status,
        tools: (listing?.tools ?? []).map((tool) => ({
          name: tool.name,
          ...(tool.description !== undefined && {
            description: tool.description,
          }),
          ...(tool.annotations && { annotations: tool.annotations }),
        })),
        ...(choices.mode && { mode: choices.mode }),
        effectiveMode: effectiveModeOf(choices.mode, weight),
        pushesUpdates: !!period,
        weight,
      })
    },
    /** What the server last listed, for the connection that replaces this one. */
    listing: () => listing,
    /** Calls a tool once, as a model's call does, outside any task. */
    call: invoke,
    /** What's wanted of its resources changed: subscribe to match, once connected. */
    resubscribe: reconcile,
    /**
     * Reads a resource once: failed while not connected, as any read that
     * may work later; `unavailable` when connected but it can't be
     * subscribed to.
     */
    readResource: async (uri: string) =>
      period
        ? period.read(uri)
        : status.type === 'connected' || !updates
          ? { outcome: 'unavailable' as const }
          : { outcome: 'failed' as const, message: 'Not connected.' },
    listResources: async () => (period ? period.list() : []),
    /** The owner changed this server's mode or tool settings. */
    configure: (next: McpChoices) => {
      choices = next
      reinstall()
    },
    close: async () => {
      // Its values are unknown before the next connection reads them.
      update({ type: 'disconnected' })
      // What a call made before the next connection starts fails with.
      closing.abort(new Error(`${server.name} is disconnected.`))
      await ready
      if (connected instanceof StreamableHTTPClientTransport) {
        try {
          await connected.terminateSession()
        } catch {
          /* The session may already be expired or unreachable. */
        }
      }
      await client.close()
      status = { type: 'disconnected' }
    },
  }
}

/** Why a server's resources are unknown, in a status that isn't connected. */
function describeStatus(server: string, status: McpStatus) {
  switch (status.type) {
    case 'failed':
      return `${server} failed: ${status.error}`
    case 'needs-auth':
      return `${server} needs signing in.`
    default:
      return `${server} is ${status.type}.`
  }
}

// What a tool's declared hints mean, for the model. Only hints set true say
// anything, so an unannotated tool reads as its server wrote it.
const HINTS = [
  ['readOnlyHint', 'Read-only.'],
  ['destructiveHint', 'May be destructive.'],
  ['idempotentHint', 'Idempotent.'],
  ['openWorldHint', 'Reaches outside its server.'],
] as const

function withHints(description: string, annotations?: ToolAnnotations) {
  const notes = HINTS.filter(([hint]) => annotations?.[hint] === true)
  return notes.length === 0
    ? description
    : `${description}\n\n${notes.map(([, note]) => note).join(' ')}`
}
