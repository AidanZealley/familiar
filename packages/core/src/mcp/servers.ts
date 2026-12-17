import { z } from 'zod'
import { defineDoc } from '@earendil-works/pi-durable'
import {
  ConnectionError,
  type PluginConnectionInfo,
  type PluginSecret,
} from '../connections/index.ts'
import type { Transport } from '@modelcontextprotocol/client'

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
  /** Estimated tokens its turned-on tools' declarations cost each request when eager. */
  weight: number
}

export type McpApi = {
  /**
   * Saves and connects a server. Rejects with a ConnectionError, saving
   * nothing, when its shape is wrong. Connecting is tried through the
   * transport the host passed; a missing or failing one shows as `failed`.
   */
  add(server: McpServer): Promise<void>
  remove(name: string): Promise<void>
  reconnect(name: string): Promise<void>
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
  if (server.transport.type === 'stdio') {
    return server
  }
  const url = new URL(server.transport.url)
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
  return { ...server, transport: { ...server.transport, url: url.href } }
}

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

/**
 * Whether `server` runs on this machine or its own network: a command, or
 * an address on localhost, a private range or a Tailscale tailnet. Reading
 * one often costs nothing outside; anything else may be someone's metered
 * service.
 */
export function runsLocally(server: Pick<McpServer, 'transport'>) {
  if (server.transport.type === 'stdio') {
    return true
  }
  let host: string
  try {
    host = new URL(server.transport.url).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.ts.net') ||
    host === '::1' ||
    /^f[cd][0-9a-f]{2}:/i.test(host)
  ) {
    return true
  }
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false
  }
  const [a, b] = parts as [number, number]
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    // Tailscale's addresses (100.64.0.0/10).
    (a === 100 && b >= 64 && b <= 127)
  )
}
