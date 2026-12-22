import type { JsonValue } from '@earendil-works/chord/json'
import type { JsonObject, SetTimer } from '@earendil-works/pi-durable'
import { mcpServerOfTool } from '../mcp/connection.ts'
import type { McpResources } from '../mcp/manager.ts'
import { canonical } from '../monitors/conditions.ts'
import { readValue } from '../monitors/evaluator.ts'
import type { LatestValue, Source } from '../monitors/webhooks.ts'
import type { RoomId } from '../rooms/rooms.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import type { FamiliarId } from '../workspace/familiars.ts'

/**
 * Where a live value comes from: what a monitor can read, or a read-only
 * MCP tool, read again every `every` milliseconds while someone watches.
 */
export type LiveSource =
  Source | { tool: string; args: JsonObject; every?: number }

/**
 * A source's whole value and when it took it, or why it's unknown now. A
 * problem isn't the end: a value follows once there is one again.
 */
export type LiveUpdate = { value: JsonValue; at: number } | { problem: string }

/** A source as one of `room`'s Familiars reads it. */
export type LiveRequest = {
  room: RoomId
  familiar: FamiliarId
  source: LiveSource
}

/**
 * Values that stay current while someone looks at them, such as in a
 * printer's card. Nothing is subscribed to or read once nobody watches.
 */
export type LiveApi = {
  /**
   * Hears `source`'s value as `familiar` may read it, then each change,
   * until the returned function is called. Losing access is a problem like
   * any other, and heard at once. Everyone watching a source shares one
   * subscription or poll.
   */
  watch(
    request: LiveRequest,
    listener: (update: LiveUpdate) => void,
  ): () => void
}

/** How often a tool is read, in milliseconds. */
export const LIVE_POLL = { default: 10_000, least: 2_000, most: 3_600_000 }

type Deliver = (update: LiveUpdate) => void

/** One tool call's repeated read, shared by everyone watching it. */
type Poll = {
  request: { familiar: FamiliarId; tool: string; args: JsonObject }
  /** How often each watcher wants it; the most frequent wins. */
  watchers: Map<Deliver, number>
  latest?: LiveUpdate
  readAt: number
  reading: boolean
  /** Something changed during a read, so its answer may already be old. */
  again: boolean
  cancel?: () => void
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export function createLive(options: {
  subscribe: McpResources['subscribe']
  tools: Pick<ToolRunsApi, 'read'>
  /** Whether `familiar` is in `room`. */
  inRoom(room: RoomId, familiar: FamiliarId): Promise<boolean>
  /** The MCP connections `familiar` uses now. */
  connections(familiar: FamiliarId): Promise<readonly string[]>
  /** What a webhook last said; `unavailable` if it's off for `familiar`. */
  webhook(
    familiar: FamiliarId,
    id: string,
    subject: string | undefined,
  ): Promise<LatestValue | undefined | 'unavailable'>
  now: () => number
  setTimer: SetTimer
}) {
  const { now } = options
  /** Everything watched: what a change has to reach. */
  const watched = new Set<{
    source: LiveSource
    refresh(): void
    stop(): void
  }>()
  const polls = new Map<string, Poll>()

  /** Waits for the next read, timed from the last one. */
  const arm = (poll: Poll) => {
    poll.cancel?.()
    poll.cancel = undefined
    if (!poll.reading && poll.watchers.size) {
      const due = poll.readAt + Math.min(...poll.watchers.values())
      poll.cancel = options.setTimer(
        () => void read(poll),
        Math.max(0, due - now()),
        { background: false },
      )
    }
  }

  /** Reads now; during a read, once more after it. */
  const read = async (poll: Poll) => {
    poll.again = true
    if (poll.reading) {
      return
    }
    poll.reading = true
    arm(poll)
    while (poll.again && poll.watchers.size) {
      poll.again = false
      const result = await options.tools
        .read(poll.request)
        .catch((error: unknown) => ({
          outcome: 'failed' as const,
          message: messageOf(error),
        }))
      poll.readAt = now()
      const update: LiveUpdate =
        result.outcome === 'read'
          ? { value: readValue(result.text), at: poll.readAt }
          : {
              problem:
                result.outcome === 'unavailable'
                  ? "This tool can't be read now."
                  : (result.message ?? 'The tool failed.'),
            }
      // The same value again isn't news, and keeps the time it came.
      if (!poll.latest || !same(poll.latest, update)) {
        poll.latest = update
        for (const deliver of [...poll.watchers.keys()]) {
          deliver(update)
        }
      }
    }
    poll.reading = false
    arm(poll)
  }

  const openTool = (
    familiar: FamiliarId,
    {
      tool,
      args,
      every = LIVE_POLL.default,
    }: Extract<LiveSource, { tool: string }>,
    deliver: Deliver,
  ) => {
    const key = canonical([familiar, tool, args])
    const poll: Poll = polls.get(key) ?? {
      request: { familiar, tool, args },
      watchers: new Map(),
      readAt: 0,
      reading: false,
      again: false,
    }
    polls.set(key, poll)
    poll.watchers.set(
      deliver,
      Math.min(LIVE_POLL.most, Math.max(LIVE_POLL.least, every)),
    )
    if (poll.latest) {
      deliver(poll.latest)
      arm(poll)
    } else if (!poll.reading) {
      void read(poll)
    }
    return () => {
      poll.watchers.delete(deliver)
      if (!poll.watchers.size) {
        polls.delete(key)
      }
      arm(poll)
    }
  }

  /** Starts what delivers an allowed source; returns what stops it. */
  const open = (
    familiar: FamiliarId,
    source: LiveSource,
    deliver: Deliver,
  ): (() => void) => {
    if ('tool' in source) {
      return openTool(familiar, source, deliver)
    }
    if ('resource' in source) {
      const { connection, resource: uri } = source
      return options.subscribe({ connection, uri }, (result) =>
        deliver(
          result.outcome === 'read'
            ? { value: readValue(result.text), at: now() }
            : { problem: result.message ?? "It can't be read now." },
        ),
      )
    }
    // A webhook's value comes with each check.
    return () => {}
  }

  /** Why `source` can't be read, or that it can, with a webhook's value. */
  const check = async ({
    room,
    familiar,
    source,
  }: LiveRequest): Promise<{ refused: string } | { update?: LiveUpdate }> => {
    if (!(await options.inRoom(room, familiar))) {
      return { refused: "This Familiar isn't in the room." }
    }
    if ('webhook' in source) {
      const latest = await options.webhook(
        familiar,
        source.webhook,
        source.subject,
      )
      return latest === 'unavailable'
        ? { refused: "This Familiar can't read this webhook." }
        : {
            update: latest
              ? { value: latest.value, at: latest.at }
              : { problem: 'Nothing has been sent yet.' },
          }
    }
    if (
      'resource' in source &&
      !(await options.connections(familiar)).includes(source.connection)
    ) {
      return { refused: `This Familiar doesn't use ${source.connection}.` }
    }
    // A tool is checked by each read.
    return {}
  }

  const watch: LiveApi['watch'] = (request, listener) => {
    let stopped = false
    let end: (() => void) | undefined
    let last: LiveUpdate | undefined
    const deliver: Deliver = (update) => {
      if (!stopped && !(last && canonical(last) === canonical(update))) {
        last = update
        listener(update)
      }
    }
    const close = () => {
      end?.()
      end = undefined
    }
    // One check at a time, so an older answer never lands after a newer one.
    let tail = Promise.resolve()
    const refresh = () => {
      tail = tail.then(async () => {
        if (stopped) {
          return
        }
        const checked = await check(request).catch((error: unknown) => ({
          refused: messageOf(error),
        }))
        if (stopped) {
          return
        }
        if ('refused' in checked) {
          close()
          deliver({ problem: checked.refused })
          return
        }
        end ??= open(request.familiar, request.source, deliver)
        if (checked.update) {
          deliver(checked.update)
        }
      })
    }
    const entry = {
      source: request.source,
      refresh,
      stop: () => {
        stopped = true
        watched.delete(entry)
        close()
      },
    }
    watched.add(entry)
    refresh()
    return entry.stop
  }

  return {
    api: { watch } satisfies LiveApi,
    /** The webhook `id` heard something. */
    received: (id: string) => {
      for (const { source, refresh } of watched) {
        if ('webhook' in source && source.webhook === id) {
          refresh()
        }
      }
    },
    /** What Familiars can read may have changed: everything is checked again. */
    changed: () => {
      watched.forEach(({ refresh }) => refresh())
      polls.forEach((poll) => void read(poll))
    },
    /**
     * A tool of `server` that may change things was called, by anyone: what
     * is polled there is read at once rather than when next due.
     */
    called: (server: string) => {
      for (const poll of polls.values()) {
        if (mcpServerOfTool(poll.request.tool) === server) {
          void read(poll)
        }
      }
    },
    close: () => [...watched].forEach(({ stop }) => stop()),
  }
}

/** Whether two updates say the same, whenever each was read. */
const same = (a: LiveUpdate, b: LiveUpdate) =>
  'problem' in a || 'problem' in b
    ? canonical(a) === canonical(b)
    : canonical(a.value) === canonical(b.value)
