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
/** The first wait before subscribing again after the server ended one. */
const RESUBSCRIBE_MS = 1_000
/** The longest wait between attempts to subscribe again. */
const RESUBSCRIBE_MAX_MS = 60_000

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** A read's text: its text contents joined; a binary resource has none. */
const textOf = (contents: readonly ResourceContents[]) =>
  contents
    .flatMap((content) => ('text' in content ? [content.text] : []))
    .join('\n')

/** Resolves after `ms`, or as soon as `signal` aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const abort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })

/** One URI's subscription within a period: started by reconcile, ended by abort. */
type Lifetime = {
  /** Its server says it changed: read it again. */
  changed(): void
  abort(): void
  /** Once it has unsubscribed, or given up. */
  ended: Promise<void>
}

/**
 * One connected period of a connection: from its status becoming
 * connected to its leaving that status or closing. It holds one lifetime
 * per wanted URI, and `reconcile`, which runs at once, is the only writer
 * of which: a URI no longer wanted is aborted, a newly wanted one starts.
 * Nothing is delivered once the period or a lifetime has ended, as every
 * call they make takes their signal.
 */
export function openPeriod(client: Client, resources: ServerResources) {
  const period = new AbortController()
  const lifetimes = new Map<string, Lifetime>()
  /**
   * When each URI's latest lifetime ended: the next one for it subscribes
   * only after, as a 2025 subscription belongs to the session, so a late
   * unsubscribe would undo it.
   */
  const ends = new Map<string, Promise<void>>()
  const subscribable = () =>
    client.getServerCapabilities()?.resources?.subscribe === true

  const read = async (
    uri: string,
    signal: AbortSignal,
  ): Promise<ResourceRead> => {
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

  /**
   * Subscribes to `uri`, reads it, and reads it again on each change: at
   * most one read under way, and one more if it changed meanwhile. If the
   * server ends the subscription, it's unknown until subscribed again,
   * after a backoff. Unsubscribes as it ends.
   */
  const start = (uri: string, after: Promise<void>): Lifetime => {
    const own = new AbortController()
    const signal = AbortSignal.any([period.signal, own.signal])
    const deliver = (result: ResourceRead) => {
      if (!signal.aborted) {
        resources.deliver(uri, result)
      }
    }
    // Owned by this lifetime: set by a change, the server ending it, or an
    // abort; `wake` resumes its loop when it waits for one.
    let dirty = false
    let remoteEnded = false
    let wake: (() => void) | undefined
    signal.addEventListener('abort', () => wake?.(), { once: true })

    const subscribe = async () => {
      const options = { timeout: TIMEOUT_MS, signal }
      if (client.getProtocolEra() !== 'modern') {
        // Not abortable: once sent, the server may hold it, so it's always
        // followed by an unsubscribe.
        await client.subscribeResource({ uri }, { timeout: TIMEOUT_MS })
        return {
          honored: true,
          stop: () => client.unsubscribeResource({ uri }),
        }
      }
      const subscription = await client.listen(
        { resourceSubscriptions: [uri] },
        options,
      )
      void subscription.closed.then((how) => {
        if (how !== 'local') {
          remoteEnded = true
          wake?.()
        }
      })
      return {
        honored:
          subscription.honoredFilter.resourceSubscriptions?.includes(uri) ===
          true,
        stop: () => subscription.close(),
      }
    }

    const ended = (async () => {
      await after
      if (!subscribable()) {
        deliver({
          outcome: 'failed',
          message: "Its server doesn't let clients subscribe to resources.",
        })
        return
      }
      for (let attempt = 0; !signal.aborted; attempt++) {
        let stop: (() => Promise<unknown>) | undefined
        // Before subscribing: the server may end it as soon as it's made.
        remoteEnded = false
        try {
          const subscribed = await subscribe()
          stop = subscribed.stop
          if (!subscribed.honored) {
            deliver({
              outcome: 'failed',
              message: "Its server won't tell of changes to it.",
            })
            return
          }
          dirty = true
          while (!signal.aborted && !remoteEnded) {
            if (dirty) {
              dirty = false
              const value = await read(uri, signal)
              deliver(value)
              // A failed read ends this attempt: unsubscribed, it's
              // subscribed and read again after the backoff, so a lost
              // change notice can't leave the value failed for good.
              if (value.outcome !== 'read') {
                break
              }
              // Backs off afresh only once a value came through: a server
              // that acks and then ends it keeps backing off.
              attempt = 0
              continue
            }
            await new Promise<void>((resolve) => {
              wake = resolve
            })
            wake = undefined
          }
          if (remoteEnded) {
            deliver({
              outcome: 'failed',
              message: 'The server ended the subscription.',
            })
          }
        } catch (error) {
          deliver({ outcome: 'failed', message: messageOf(error) })
        } finally {
          await stop?.().catch(() => {})
        }
        await pause(
          Math.min(RESUBSCRIBE_MS * 2 ** attempt, RESUBSCRIBE_MAX_MS),
          signal,
        )
      }
    })()

    return {
      changed: () => {
        dirty = true
        wake?.()
      },
      abort: () => own.abort(),
      ended,
    }
  }

  return {
    /** Starts a lifetime for each wanted URI without one, and aborts the rest. */
    reconcile: () => {
      if (period.signal.aborted) {
        return
      }
      const wanted = resources.wanted()
      for (const [uri, lifetime] of lifetimes) {
        if (!wanted.has(uri)) {
          lifetime.abort()
          lifetimes.delete(uri)
        }
      }
      for (const uri of wanted) {
        if (!lifetimes.has(uri)) {
          const lifetime = start(uri, ends.get(uri) ?? Promise.resolve())
          lifetimes.set(uri, lifetime)
          ends.set(uri, lifetime.ended)
        }
      }
    },
    /** The server says `uri` changed. */
    changed: (uri: string) => lifetimes.get(uri)?.changed(),
    /**
     * Ends the period: every lifetime stops. The connection says why its
     * values are unknown.
     */
    end: () => period.abort(),
    /** Whether its server lets clients subscribe to resources. */
    subscribable,
    /** Reads `uri` once, if it can be subscribed to: a dry run's value. */
    read: async (
      uri: string,
    ): Promise<ResourceRead | { outcome: 'unavailable' }> =>
      subscribable() ? read(uri, period.signal) : { outcome: 'unavailable' },
    /** The resources that can be subscribed to, as the server lists them now. */
    list: async (): Promise<SubscribableResource[]> => {
      if (!subscribable()) {
        return []
      }
      const { resources: listed } = await client.listResources(undefined, {
        timeout: TIMEOUT_MS,
        signal: period.signal,
      })
      return listed.map(({ uri, name, title, description }) => ({
        uri,
        name: title ?? name,
        ...(description !== undefined && { description }),
      }))
    },
  }
}

export type Period = ReturnType<typeof openPeriod>
