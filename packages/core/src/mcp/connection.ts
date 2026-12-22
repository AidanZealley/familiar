import {
  BACKGROUND_CONTEXT,
  type Context,
  withAbortSignal,
} from '@earendil-works/chord/context'
import type {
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
import type { FamiliarId } from '../workspace/familiars.ts'
import { idleDeadline, type IdleDeadline } from './deadline.ts'
import { httpTransport, type Listen } from './http-transport.ts'
import {
  allowsUpdates,
  AUTO_CODE_TOKENS,
  type McpHttpTransport,
  type McpMode,
  type McpServer,
  type McpStdioFactory,
  type McpStatus,
} from './servers.ts'
import { declarationTokens, defineTool } from '../tools.ts'
import {
  openPeriod,
  type Period,
  type ServerResources,
} from './subscriptions.ts'
import { TIMEOUT_MS } from './timeout.ts'
import { toolResult } from './tool-result.ts'
import { openUpdateSession } from './update-session.ts'

/** One call of a server tool, by a model or a person's run. */
export type McpInvocation = {
  /** The server's own name for the tool. */
  name: string
  args: JsonObject
  familiar: FamiliarId
  callId: string
  /** The tool's name as the model sees it. */
  tool: string
}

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

/**
 * When a server that may push updates is listened to: `always`, so changes to
 * its tools are heard too, or only `while-watched`, for a host that an open
 * stream would keep from sleeping. Then nothing is open unless one of its
 * resources is wanted, and its tools are as they were when it connected.
 */
export type McpListening = 'always' | 'while-watched'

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
  tools: readonly Tool[],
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
              familiar: api.conversationId,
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

/**
 * One server's connection: its client, its status and its tools in the
 * registry, until closed. A closed connection changes nothing, whatever is
 * still finishing.
 */
export function openConnection(
  server: McpServer,
  initial: McpChoices,
  registry: Registry,
  options: {
    fetch?: PluginFetch
    secrets?: SecretStore
    stdio?: McpStdioFactory
    /** Where a server's questions for the person go; without it, it can't ask. */
    questions?: Pick<QuestionsApi, 'ask'>
    listening: McpListening
    /** What's wanted of this server's resources: the connection subscribes to it. */
    resources: ServerResources
    /** A tool not declared read-only was called, whatever came of it. */
    changing?(): void
    /** The server forgot its session; the owner of connections replaces this one. */
    expired(): void
  },
) {
  const extensionName = mcpExtensionName(server.name)
  const closing = new AbortController()
  const { signal } = closing
  // What the connection knows: its status and the server's tools, written
  // only here, and the owner's choices, written only by `configure`. The
  // registry's extension and `info()` are derived from them.
  let status: McpStatus = { type: 'connecting' }
  let tools: Tool[] = []
  let choices = initial
  let instructions: string | undefined
  // The turned-on tools' weight, as last installed.
  let weight = 0
  // Only reconcile opens or ends subscriptions, while the connection
  // can receive resource updates.
  let period: Period | undefined
  const updates = allowsUpdates(server.transport)
  const always = updates && options.listening === 'always'
  // Legacy HTTP delivers changes on a standalone GET. A server may decline
  // that stream with 405 even if it accepts resources/subscribe.
  let legacyStream = false
  const listen: Listen = async (open) => {
    const response = await open()
    legacyStream = response.ok && response.body !== null
    reconcile()
    return response
  }
  /** An older HTTP server's changes, heard apart from its tools. */
  const openSession = (changed: (uri: string) => void) =>
    openUpdateSession({
      server: server.name,
      transport: (listen) =>
        httpTransportFor(server.transport as McpHttpTransport, listen),
      changed,
    })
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
    // Subscribing on the connection itself needs no stream it lacks.
    const direct =
      server.transport.type === 'stdio' || client.getProtocolEra() === 'modern'
    if (
      status.type === 'connected' &&
      updates &&
      client.getServerCapabilities()?.resources?.subscribe &&
      (direct || !always || legacyStream)
    ) {
      period ??= openPeriod(
        client,
        options.resources,
        direct || always ? undefined : openSession,
      )
      period.reconcile()
      return
    }
    void period?.end()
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
  const update = (next: McpStatus, listed = tools) => {
    if (!signal.aborted) {
      status = next
      tools = listed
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
      listChanged: always
        ? {
            tools: {
              onChanged: (error, changed) => {
                if (error) {
                  failed(error)
                  return
                }
                install(changed ?? [])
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
    familiar: FamiliarId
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
            familiar: call.familiar,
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
    const deadline = idleDeadline(CALL_IDLE_MS, callSignal)
    const call = {
      familiar: input.familiar,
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
      const tool = tools.find(({ name }) => name === input.name)
      if (tool?.annotations?.readOnlyHint !== true) {
        options.changing?.()
      }
    }
  }

  // The registry's view of this server, derived from its tools and
  // `choices` alone, so it's derived again whenever either changes.
  const install = (next = tools) => {
    try {
      const installed = mcpExtension(
        server.name,
        next,
        choices,
        invoke,
        instructions,
      )
      if (!signal.aborted) {
        registry.install(installed.extension)
        weight = installed.weight
        update({ type: 'connected' }, next)
      }
    } catch (error) {
      failed(error)
    }
  }

  const token = () =>
    options.secrets?.get({ kind: 'mcp', name: server.name }, 'token') ??
    Promise.resolve(undefined)

  const httpTransportFor = (config: McpHttpTransport, listen?: Listen) => {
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
      listen,
    )
  }

  const transportFor = (config: McpServer['transport']): Transport => {
    if (config.type === 'stdio') {
      if (!options.stdio) {
        throw new Error('This host has no MCP stdio transport.')
      }
      return options.stdio(config)
    }
    return httpTransportFor(config, always ? listen : undefined)
  }

  // Set once connected: only an open session is ended on close.
  let connected: Transport | undefined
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
      instructions = client.getInstructions()
      connected = transport
      install(listed.tools)
      // Only an established client reports closing; a failed start may
      // finish closing later.
      client.onclose = () => {
        if (!signal.aborted) {
          registry.uninstall({ name: extensionName })
          update({ type: 'disconnected' }, [])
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
        tools: tools.map((tool) => ({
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
      if (status.type === 'connected') {
        install()
      }
    },
    close: async () => {
      const ended = period?.end()
      // Its values are unknown before the next connection reads them.
      update({ type: 'disconnected' })
      closing.abort()
      registry.uninstall({ name: extensionName })
      await ready
      if (connected instanceof StreamableHTTPClientTransport) {
        try {
          await connected.terminateSession()
        } catch {
          /* The session may already be expired or unreachable. */
        }
      }
      await client.close()
      await ended
      status = { type: 'disconnected' }
      tools = []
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
