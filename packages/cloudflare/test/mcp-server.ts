import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import {
  createMcpHandler,
  Server,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'

/** A resource and a tool that both say how the printer is. */
export const STATUS = 'printer://status'

/**
 * A printer's MCP server, run in Node beside the tests, so they see its side
 * of every request the object under test leaves open. `legacy` keeps sessions
 * and sends changes on each one's own stream; `modern` has a stream for each
 * subscription.
 */
export async function printerServer(era: 'legacy' | 'modern') {
  let state = 'idle'
  let reads = 0
  const open = new Set<{ name: string }>()

  const make = () => {
    const server = new Server(
      { name: 'printer', version: '1.0.0' },
      {
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: true },
        },
      },
    )
    server.setRequestHandler('tools/list', () => ({
      tools: [
        {
          name: 'status',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
        },
      ],
    }))
    server.setRequestHandler('tools/call', () => {
      reads += 1
      return { content: [{ type: 'text', text: JSON.stringify({ state }) }] }
    })
    server.setRequestHandler('resources/list', () => ({
      resources: [{ uri: STATUS, name: 'Status' }],
    }))
    server.setRequestHandler('resources/read', ({ params }) => ({
      contents: [{ uri: params.uri, text: JSON.stringify({ state }) }],
    }))
    server.setRequestHandler('resources/subscribe', () => ({}))
    server.setRequestHandler('resources/unsubscribe', () => ({}))
    return server
  }

  const modern = createMcpHandler(make, { legacy: 'reject' })
  const sessions = new Map<
    string,
    { server: Server; transport: WebStandardStreamableHTTPServerTransport }
  >()
  const answer = async (request: Request) => {
    if (era === 'modern') {
      return modern.fetch(request)
    }
    const known = sessions.get(request.headers.get('mcp-session-id') ?? '')
    if (known) {
      return known.transport.handleRequest(request)
    }
    const server = make()
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { server, transport })
      },
      onsessionclosed: (id) => {
        sessions.delete(id)
      },
    })
    await server.connect(transport)
    return transport.handleRequest(request)
  }

  const http = createServer(async (incoming, outgoing) => {
    const body = await text(incoming)
    const method = body && (JSON.parse(body) as { method?: string }).method
    const request = { name: method || incoming.method! }
    open.add(request)
    outgoing.on('close', () => open.delete(request))
    const response = await answer(
      new Request(`http://printer.test${incoming.url}`, {
        method: incoming.method,
        headers: incoming.headers as Record<string, string>,
        ...(body && { body }),
      }),
    )
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    outgoing.flushHeaders()
    if (response.body) {
      const stream = Readable.fromWeb(response.body as unknown as NodeStream)
      stream.on('error', () => outgoing.destroy())
      outgoing.on('close', () => stream.destroy())
      stream.pipe(outgoing)
    } else {
      outgoing.end()
    }
  })
  await new Promise<void>((resolve) =>
    http.listen(0, '127.0.0.1', () => resolve()),
  )

  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    /** Requests still being answered, such as a stream of changes. */
    open: () => [...open].map(({ name }) => name),
    /** How many times its tool has been called. */
    reads: () => reads,
    /** Sessions it was asked for and not told are over. */
    sessions: () => sessions.size,
    change: async (next: string) => {
      state = next
      modern.notify.resourceUpdated(STATUS)
      for (const { server } of sessions.values()) {
        await server.sendResourceUpdated({ uri: STATUS })
      }
    },
    close: async () => {
      http.closeAllConnections()
      await new Promise((resolve) => http.close(resolve))
    },
  }
}

const text = async (incoming: IncomingMessage) => {
  const chunks: Uint8Array[] = []
  for await (const chunk of incoming) {
    chunks.push(chunk as Uint8Array)
  }
  return Buffer.concat(chunks).toString()
}
