import {
  Client,
  type StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import type { Listen } from './http-transport.ts'
import { TIMEOUT_MS } from './timeout.ts'

/**
 * A session with an older HTTP server that only hears its changes, apart
 * from the one its tools are called on. The server's change notices come on
 * a stream the SDK opens with the session and can't close alone, so this one
 * is opened when they're wanted and closed when they aren't.
 */
export type UpdateSession = {
  /** Its client, once it hears changes; rejects if it can't. */
  ready: Promise<Client>
  /** Aborted once it's over, whoever ended it. */
  over: AbortSignal
  /** Ends it, telling the server. */
  close(): Promise<void>
}

export function openUpdateSession(options: {
  /** The server's name. */
  server: string
  transport(listen: Listen): StreamableHTTPClientTransport
  /** The server says `uri` changed. */
  changed(uri: string): void
}): UpdateSession {
  const ending = new AbortController()
  const over = ending.signal
  const client = new Client({ name: 'familiar', version: '1.0.0' })
  client.setNotificationHandler(
    'notifications/resources/updated',
    ({ params: { uri } }) => options.changed(uri),
  )

  let hears!: () => void
  let fails!: (reason: unknown) => void
  const listening = new Promise<void>((resolve, reject) => {
    hears = resolve
    fails = reject
  })
  // Whoever subscribes hears it through `ready`.
  listening.catch(() => {})
  over.addEventListener('abort', () => fails(over.reason))

  const transport = options.transport(async (open) => {
    const response = await open().catch((error: unknown) => {
      fails(error)
      throw error
    })
    if (!response.ok || !response.body) {
      fails(
        new Error(`${options.server} isn't providing live resource updates.`),
      )
      return response
    }
    hears()
    // Over with its stream: a change could be missed before the SDK opened
    // another, so what's watched is subscribed to and read again instead.
    const { readable, writable } = new TransformStream()
    void response.body.pipeTo(writable).then(close, close)
    return new Response(readable, response)
  })

  let closed: Promise<void> | undefined
  const close = () =>
    (closed ??= (async () => {
      ending.abort()
      // The session may already have ended, or the server be unreachable.
      await transport.terminateSession().catch(() => {})
      await client.close()
    })())

  const ready = (async () => {
    const timer = setTimeout(
      () => fails(new Error(`${options.server} didn't start sending updates.`)),
      TIMEOUT_MS,
    )
    try {
      await client.connect(transport, { timeout: TIMEOUT_MS, signal: over })
      await listening
      return client
    } catch (error) {
      void close()
      throw error
    } finally {
      clearTimeout(timer)
    }
  })()
  ready.catch(() => {})

  return { ready, over, close }
}
