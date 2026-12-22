import type { LiveSource, LiveUpdate } from '@familiar-ai/core/http'
import { openEvents, type Connected, type Connection } from './events.ts'

/** A source as one of the room's Familiars, by ID, reads it. */
export type LiveRequest = { familiar: number; source: LiveSource }

export type Live = ReturnType<typeof createLive>

type Watched = {
  request: LiveRequest
  listeners: Set<(update: LiveUpdate) => void>
  latest?: LiveUpdate
}

/** Why values are unknown while the stream is `connection`; open says nothing,
 * and nor does paused, as nobody is looking. */
const PROBLEMS: Partial<Record<Connection, string>> = {
  reconnecting: 'The connection was lost.',
  unauthorized: "You can't watch this.",
  failed: "Live values can't be read.",
  outdated: 'Reload to see live values.',
}

/** Long enough for a screen of cards to come or go as one change. */
const SETTLE_MS = 20

/**
 * Live values over one stream at `url`, which names everything watched, so
 * a change to that opens it again. Values are kept across that, and across
 * a lost connection, whose problem each listener hears.
 */
export function createLive(
  url: string,
  fetch: typeof globalThis.fetch,
  connected?: Connected,
) {
  const watched = new Map<string, Watched>()
  let stream: { keys: string; disconnect(): void } | undefined
  let settling: ReturnType<typeof setTimeout> | undefined
  let ended = false

  const tell = (entry: Watched, update: LiveUpdate) => {
    entry.latest = update
    for (const listener of [...entry.listeners]) {
      listener(update)
    }
  }

  const reopen = () => {
    settling = undefined
    for (const [key, { listeners }] of watched) {
      if (!listeners.size) {
        watched.delete(key)
      }
    }
    const keys = JSON.stringify([...watched.keys()])
    if (ended || stream?.keys === keys) {
      return
    }
    stream?.disconnect()
    stream = undefined
    if (!watched.size) {
      return
    }
    const entries = [...watched.values()]
    const events = openEvents(
      url,
      fetch,
      (connection) => {
        const problem = PROBLEMS[connection]
        if (problem) {
          entries.forEach((entry) => tell(entry, { problem }))
        }
      },
      { body: { sources: entries.map(({ request }) => request) }, connected },
    )
    events.on('live', ({ source, update }) => {
      const entry = entries[source]
      if (entry) {
        tell(entry, update)
      }
    })
    stream = { keys, disconnect: events.disconnect }
  }
  const settle = () => {
    settling ??= setTimeout(reopen, SETTLE_MS)
  }

  return {
    watch: (
      { familiar, source }: LiveRequest,
      onUpdate: (update: LiveUpdate) => void,
    ) => {
      const key = JSON.stringify([familiar, source])
      const entry: Watched = watched.get(key) ?? {
        request: { familiar, source },
        listeners: new Set(),
      }
      watched.set(key, entry)
      // Its own function, even if a callback is reused.
      const listener = (update: LiveUpdate) => onUpdate(update)
      entry.listeners.add(listener)
      if (entry.latest) {
        const { latest } = entry
        queueMicrotask(() => {
          if (entry.listeners.has(listener) && entry.latest === latest) {
            listener(latest)
          }
        })
      }
      settle()
      return () => {
        entry.listeners.delete(listener)
        // Kept until then, for a card that's only drawn again.
        settle()
      }
    },
    disconnect: () => {
      ended = true
      clearTimeout(settling)
      stream?.disconnect()
    },
  }
}
