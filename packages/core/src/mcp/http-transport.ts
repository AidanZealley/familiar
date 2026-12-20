import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { authorizedFetch, type PluginFetch } from '../connections/index.ts'
import {
  allowsUpdates,
  tokenDeclaration,
  type McpHttpTransport,
} from './servers.ts'

/** Only this owner-chosen endpoint may use the host's private-network access. */
export function httpTransport(
  config: McpHttpTransport,
  fetch: PluginFetch,
  token: () => Promise<string>,
  signal: AbortSignal,
  onStream: (open: boolean) => void,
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
      if (standalone && !allowsUpdates(config)) {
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
      const response =
        config.auth.type === 'bearer'
          ? await authorizedFetch(
              fetch,
              tokenDeclaration(config),
              token,
              request.url,
              settings,
            )
          : await fetch(request.url, settings)
      if (standalone) {
        onStream(response.ok && response.body !== null)
      }
      return response
    },
  })
}
