import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { authorizedFetch, type PluginFetch } from '../connections/index.ts'
import { tokenDeclaration, type McpHttpTransport } from './servers.ts'

/**
 * Handles the stream an older server sends its change notices on, which the
 * SDK asks for once connected: calls `open` for it and returns its response.
 */
export type Listen = (open: () => Promise<Response>) => Promise<Response>

/**
 * Only this owner-chosen endpoint may use the host's private-network access.
 * Without `listen`, the stream of change notices is never opened.
 */
export function httpTransport(
  config: McpHttpTransport,
  fetch: PluginFetch,
  token: () => Promise<string>,
  signal: AbortSignal,
  listen?: Listen,
) {
  return new StreamableHTTPClientTransport(new URL(config.url), {
    fetch: async (input, init) => {
      const request = new Request(input, init)
      if (
        request.url !== config.url ||
        !['GET', 'POST', 'DELETE'].includes(request.method)
      ) {
        throw new Error('MCP requests must use the configured endpoint.')
      }
      // A resume request has an event ID. Leave it to the SDK even when
      // the optional standalone listener is disabled.
      const standalone =
        request.method === 'GET' && !request.headers.has('Last-Event-ID')
      if (standalone && !listen) {
        return new Response(null, { status: 405, headers: { Allow: 'POST' } })
      }
      const settings: RequestInit = {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        signal: AbortSignal.any([
          request.method === 'DELETE' ? AbortSignal.timeout(2_000) : signal,
          request.signal,
        ]),
        // Never followed: a redirect comes back as a failed response. Workers
        // refuse 'error'.
        redirect: 'manual',
      }
      const send = () =>
        config.auth.type === 'bearer'
          ? authorizedFetch(
              fetch,
              tokenDeclaration(config),
              token,
              request.url,
              settings,
            )
          : fetch(request.url, settings)
      return standalone && listen ? listen(send) : send()
    },
  })
}
