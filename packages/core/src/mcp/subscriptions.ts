import type { Client, ResourceContents } from '@modelcontextprotocol/client'

/** A subscribed resource's latest text, or why it's unknown now. */
export type ResourceRead =
  { outcome: 'read'; text: string } | { outcome: 'failed'; message?: string }

/** A resource a client can subscribe to, as its server lists it. */
export type SubscribableResource = {
  uri: string
  name: string
  description?: string
}

/** What's wanted of one server's resources, and where their reads go. */
export type ServerResources = {
  /** The URIs subscribed to now: read on every reconcile, never kept. */
  wanted(): ReadonlySet<string>
  deliver(uri: string, read: ResourceRead): void
}

const TIMEOUT_MS = 15_000

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** A read's text: its text contents joined; a binary resource has none. */
const textOf = (contents: readonly ResourceContents[]) =>
  contents
    .flatMap((content) => ('text' in content ? [content.text] : []))
    .join('\n')

/**
 * One connection's resource subscriptions, kept in step with what's wanted
 * of its server, through the SDK's own interface for the era the
 * connection negotiated: `resources/subscribe` on a 2025 connection, one
 * `subscriptions/listen` per URI on a 2026 one. Both deliver
 * `notifications/resources/updated` to the same handler.
 *
 * Everything that subscribes or reads runs in one serial queue, so reads
 * land in the order they were made, and a URI is never read twice at once:
 * a notification only queues a read when none is queued, so a chatty
 * server costs one read at a time. Nothing is delivered once `signal`
 * aborts, the connection's close.
 */
export function resourceSubscriptions(
  client: Client,
  resources: ServerResources,
  signal: AbortSignal,
) {
  /**
   * The URIs subscribed to on the wire, with how to stop each. Written in
   * the queue, and emptied by `lose`, which can't wait for it.
   */
  const live = new Map<string, () => Promise<unknown>>()
  /** URIs with a read queued. */
  const queued = new Set<string>()
  let queue = Promise.resolve()
  const enqueue = (work: () => Promise<void>) => {
    queue = queue.then(work).catch(() => {})
  }
  const deliver = (uri: string, read: ResourceRead) => {
    if (!signal.aborted) {
      resources.deliver(uri, read)
    }
  }
  const subscribable = () =>
    client.getServerCapabilities()?.resources?.subscribe === true

  const read = async (uri: string): Promise<ResourceRead> => {
    try {
      const { contents } = await client.readResource(
        { uri },
        { cacheMode: 'bypass', timeout: TIMEOUT_MS, signal },
      )
      return { outcome: 'read', text: textOf(contents) }
    } catch (error) {
      return { outcome: 'failed', message: messageOf(error) }
    }
  }

  const subscribe = async (uri: string) => {
    const options = { timeout: TIMEOUT_MS, signal }
    if (client.getProtocolEra() !== 'modern') {
      await client.subscribeResource({ uri }, options)
      return () => client.unsubscribeResource({ uri })
    }
    const subscription = await client.listen(
      { resourceSubscriptions: [uri] },
      options,
    )
    const stop = () => subscription.close()
    // The server ended it: unknown until the next reconcile subscribes
    // again. Only if it's still the live one: its end is its own lifetime,
    // which can outlast its place in `live` while a reconcile replaces it.
    void subscription.closed.then((how) => {
      if (how !== 'local') {
        enqueue(async () => {
          if (live.get(uri) === stop) {
            live.delete(uri)
            deliver(uri, {
              outcome: 'failed',
              message: 'The server ended the subscription.',
            })
          }
        })
      }
    })
    return stop
  }

  client.setNotificationHandler(
    'notifications/resources/updated',
    ({ params: { uri } }) => {
      if (!live.has(uri) || queued.has(uri)) {
        return
      }
      queued.add(uri)
      enqueue(async () => {
        queued.delete(uri)
        if (live.has(uri)) {
          deliver(uri, await read(uri))
        }
      })
    },
  )

  return {
    /**
     * Subscribes to every wanted URI not yet subscribed to, reading each
     * once, and stops the rest: on connecting, and whenever what's wanted
     * changes. One the server can't subscribe to is failed, not retried.
     */
    reconcile: () =>
      enqueue(async () => {
        const wanted = resources.wanted()
        for (const [uri, stop] of live) {
          if (!wanted.has(uri)) {
            live.delete(uri)
            await stop().catch(() => {})
          }
        }
        for (const uri of wanted) {
          if (live.has(uri) || signal.aborted) {
            continue
          }
          if (!subscribable()) {
            deliver(uri, {
              outcome: 'failed',
              message: "Its server doesn't let clients subscribe to resources.",
            })
            continue
          }
          try {
            live.set(uri, await subscribe(uri))
          } catch (error) {
            deliver(uri, { outcome: 'failed', message: messageOf(error) })
            continue
          }
          deliver(uri, await read(uri))
        }
      }),
    /**
     * The connection was lost, closed or failed: every wanted URI is
     * unknown now, with `message` for why. Delivered at once, ahead of
     * anything queued.
     */
    lose: (message: string) => {
      // A failed status can leave the client up: stop what's on the wire,
      // so connecting again subscribes and reads afresh.
      for (const stop of live.values()) {
        void stop().catch(() => {})
      }
      live.clear()
      for (const uri of resources.wanted()) {
        deliver(uri, { outcome: 'failed', message })
      }
    },
    /** Reads `uri` once, if it can be subscribed to: a dry run's value. */
    read: async (
      uri: string,
    ): Promise<ResourceRead | { outcome: 'unavailable' }> =>
      subscribable() ? read(uri) : { outcome: 'unavailable' },
    /** The resources that can be subscribed to, as the server lists them now. */
    list: async (): Promise<SubscribableResource[]> => {
      if (!subscribable()) {
        return []
      }
      const { resources: listed } = await client.listResources(undefined, {
        timeout: TIMEOUT_MS,
        signal,
      })
      return listed.map(({ uri, name, title, description }) => ({
        uri,
        name: title ?? name,
        ...(description !== undefined && { description }),
      }))
    },
  }
}
