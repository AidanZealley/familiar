import { z } from 'zod'
import {
  defineDoc,
  defineDocFamily,
  type JsonObject,
} from '@earendil-works/pi-durable'
import {
  ConnectionError,
  type PluginConnectionInfo,
  type PluginSecret,
} from '../connections/index.ts'
import type { Tool, Transport } from '@modelcontextprotocol/client'

/** A server Familiar won't save, because its shape is wrong. */
export class McpConfigError extends ConnectionError {}

const serverSchema = z.object({
  // Each tool is named `mcp__<name>__<tool>`, which providers limit to 64
  // letters, digits, `_` and `-`. The web app's form repeats this rule.
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  transport: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('http'),
      url: z.url(),
      listenForUpdates: z.boolean().optional(),
      auth: z.object({ type: z.enum(['none', 'bearer']) }),
    }),
    z.object({
      type: z.literal('stdio'),
      command: z.string().min(1),
      args: z.array(z.string()).default([]),
    }),
  ]),
  /** How its tools reach the model (see `McpMode`); unset decides by weight. */
  mode: z.enum(['eager', 'code']).optional(),
})

/**
 * How a server's tools reach the model. `eager`: offered as plain tools on
 * every request. `code`: never offered; scripts call them through the
 * `codemode` tool, which lists the server in one line.
 */
export type McpMode = 'eager' | 'code'

/**
 * Above this weight, in estimated tokens, a server with no mode chosen is in
 * code mode.
 */
export const AUTO_CODE_TOKENS = 3000

export type McpServer = z.infer<typeof serverSchema>
export type McpHttpTransport = Extract<McpServer['transport'], { type: 'http' }>
export type McpStdioTransport = Extract<
  McpServer['transport'],
  { type: 'stdio' }
>

/** Hosts opt into local processes by constructing their own SDK transport. */
export type McpStdioFactory = (config: McpStdioTransport) => Transport

export type McpStatus =
  | { type: 'connecting' | 'connected' | 'disconnected' | 'needs-auth' }
  | { type: 'failed'; error: string }

export type McpConnectionInfo = Omit<PluginConnectionInfo, 'kind'> & {
  status: McpStatus
  kind: 'mcp'
  transport: McpServer['transport']
  /** The owner's choice; unset decides by `weight`. */
  mode?: McpMode
  /** The mode in effect: `mode`, or code above `AUTO_CODE_TOKENS`. */
  effectiveMode: McpMode
  /**
   * Connected, and lets clients subscribe to its resources, so monitors
   * can watch them.
   */
  pushesUpdates: boolean
  /** Estimated tokens its turned-on tools' declarations cost each request when eager. */
  weight: number
}

export const allowsUpdates = (transport: McpServer['transport']) =>
  transport.type === 'stdio' || transport.listenForUpdates !== false

export class ConfirmMonitorRemoval extends Error {
  readonly count: number
  constructor(count: number) {
    super(`Switching off live updates would remove ${count} monitors.`)
    this.count = count
  }
}

export type McpApi = {
  /**
   * Saves and connects a server. Rejects with a ConnectionError, saving
   * nothing, when its shape is wrong. Connecting is tried through the
   * transport the host passed; a missing or failing one shows as `failed`.
   */
  add(server: McpServer): Promise<void>
  monitorCount(name: string): number
  remove(name: string): Promise<void>
  reconnect(name: string): Promise<void>
  setListenForUpdates(
    name: string,
    enabled: boolean,
    confirmed?: number,
  ): Promise<void>
  /**
   * Changes how the server is reached, then reconnects. Its name, tool
   * settings, mode, monitors and choice to listen for updates stay. Its token
   * is deleted unless the server still takes one at the same origin, so a
   * saved token never goes anywhere new. Rejects like `add`.
   */
  setTransport(name: string, transport: McpServer['transport']): Promise<void>
  /** Chooses how its tools reach the model; null lets its weight decide. */
  setMode(name: string, mode: McpMode | null): Promise<void>
}

export const McpServers = defineDoc<{ servers: McpServer[] }>({
  kind: 'familiar.mcp',
  version: 1,
  scope: 'session',
  initial: () => ({ servers: [] }),
  checkpointWhen: () => true,
})

/** What Familiar uses of a server's tool. */
export type McpTool = Pick<Tool, 'name' | 'description' | 'annotations'> & {
  inputSchema: JsonObject
}

/** What a server listed when it last connected. */
export type McpListing = { tools: McpTool[]; instructions: string | null }

/**
 * Each server's last listing, by name, so its tools are there from the start
 * of the next open. Written only as a connection lists something new, and
 * gone with the server.
 */
export const McpListings = defineDocFamily<{ listing?: McpListing }, null>({
  kind: 'familiar.mcp-listing',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
})

/** A mode to choose, or null to let a server's weight decide. */
export function parseMode(value: unknown): McpMode | null {
  const parsed = serverSchema.shape.mode.unwrap().nullable().safeParse(value)
  if (!parsed.success) {
    throw new McpConfigError('Choose eager, code or null.')
  }
  return parsed.data
}

/** Used by both the owner API and HTTP input validation. */
export function parseServer(value: unknown): McpServer {
  const parsed = serverSchema.safeParse(value)
  if (!parsed.success) {
    throw new McpConfigError(parsed.error.message)
  }
  const server = parsed.data
  return { ...server, transport: parseTransport(server.transport) }
}

/** As `parseServer`, for a transport alone. */
export function parseTransport(value: unknown): McpServer['transport'] {
  const parsed = serverSchema.shape.transport.safeParse(value)
  if (!parsed.success) {
    throw new McpConfigError(parsed.error.message)
  }
  const transport = parsed.data
  if (transport.type === 'stdio') {
    return transport
  }
  const url = new URL(transport.url)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new McpConfigError(
      'Use HTTP or HTTPS without embedded credentials, query or fragment.',
    )
  }
  return { ...transport, url: url.href }
}

/** Whether a token saved for `from` may be sent by `to`. */
export const keepsToken = (
  from: McpServer['transport'],
  to: McpServer['transport'],
) =>
  from.type === 'http' &&
  to.type === 'http' &&
  to.auth.type === 'bearer' &&
  new URL(from.url).origin === new URL(to.url).origin

export function tokenDeclaration(transport: McpHttpTransport): PluginSecret {
  const url = new URL(transport.url)
  return {
    name: 'token',
    label: 'Bearer token',
    sendAs: {
      header: 'Authorization',
      prefix: 'Bearer ',
      origin: url.origin,
      requests: ['GET', 'POST', 'DELETE'].map((method) => ({
        method,
        path: url.pathname,
      })),
    },
  }
}
