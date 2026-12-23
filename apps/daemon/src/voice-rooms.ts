import { randomUUID } from 'node:crypto'
import { upgradeWebSocket } from '@hono/node-server'
import { Hono } from 'hono'
import { z } from 'zod'
import { sameWords } from './displays/displays.ts'
import { LOCATION_LENGTH } from './voice-turns.ts'

/**
 * Longer than whatever answers for a room gives its own devices, so only one
 * that has gone reaches it.
 */
const ANSWER_MS = 15_000

const Message = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rooms'),
    // Kept as they're written, as that's how they're asked for. One no display
    // or spoken turn could name is passed over, without losing the others.
    rooms: z
      .array(z.string())
      .transform((rooms) =>
        rooms.filter((room) => room.trim() && room.length <= LOCATION_LENGTH),
      ),
  }),
  z.object({ type: z.literal('listening'), id: z.string() }),
  z.object({
    type: z.literal('failed'),
    id: z.string(),
    reason: z.enum(['busy', 'unavailable', 'no-response']),
  }),
])
type Said = z.infer<typeof Message>

/** How asking a room to listen ended. */
export type Listened =
  'listening' | 'starting' | Extract<Said, { type: 'failed' }>['reason']

/** What `connect` needs of a connection. */
type Connection = {
  send(message: { type: 'listen'; id: string; room: string }): void
  close(): void
}

/**
 * The rooms with something that can listen, such as a smart speaker. Whatever
 * controls those devices holds a connection and says which rooms they're in.
 * A room is known only while its connection lasts, so nothing's stored.
 */
export type VoiceRooms = {
  /** Each room once, in the words first used for it. */
  list(): string[]
  has(location: string): boolean
  /** Calls `watcher` whenever the rooms change, until the returned function. */
  watch(watcher: () => void): () => void
  /** Starts listening in a room. It always ends, within `ANSWER_MS`. */
  listen(location: string): Promise<Listened>
  /** Adds a connection: `hear` what it says, and `leave` once it has closed. */
  connect(connection: Connection): {
    hear(said: Said): void
    leave(): void
  }
}

export function openVoiceRooms(): VoiceRooms {
  /** Each connection's rooms, the newest last. */
  const connections = new Map<Connection, string[]>()
  /** The rooms being started, one at a time each, by the ID asked with. */
  const starting = new Map<
    string,
    { room: string; by: Connection; end: (how: Listened) => void }
  >()
  const watchers = new Set<() => void>()

  const setRooms = (connection: Connection, rooms?: string[]) => {
    if (rooms) {
      connections.set(connection, rooms)
    } else {
      connections.delete(connection)
    }
    watchers.forEach((watcher) => watcher())
  }
  const list = () =>
    [...connections.values()]
      .flat()
      .filter(
        (room, index, rooms) =>
          rooms.findIndex((other) => sameWords(other, room)) === index,
      )
  const leave = (connection: Connection) => {
    if (!connections.has(connection)) {
      return
    }
    setRooms(connection)
    for (const { by, end } of [...starting.values()]) {
      if (by === connection) {
        end('unavailable')
      }
    }
  }

  return {
    list,
    has: (location) => list().some((room) => sameWords(room, location)),
    watch: (watcher) => {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },
    listen: (location) => {
      if (
        [...starting.values()].some(({ room }) => sameWords(room, location))
      ) {
        return Promise.resolve('starting')
      }
      // The newest, as an older one may have gone without closing.
      for (const [by, rooms] of [...connections].reverse()) {
        const room = rooms.find((room) => sameWords(room, location))
        if (room === undefined) {
          continue
        }
        const id = randomUUID()
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            // It answers even when its device doesn't, so it has gone. If it
            // hasn't, it connects again.
            end('no-response')
            leave(by)
            by.close()
          }, ANSWER_MS)
          const end = (how: Listened) => {
            clearTimeout(timer)
            starting.delete(id)
            resolve(how)
          }
          starting.set(id, { room, by, end })
          by.send({ type: 'listen', id, room })
        })
      }
      return Promise.resolve('unavailable')
    },
    connect: (connection) => {
      connections.set(connection, [])
      return {
        hear: (said) => {
          if (said.type !== 'rooms') {
            const asked = starting.get(said.id)
            if (asked?.by === connection) {
              asked.end(said.type === 'failed' ? said.reason : 'listening')
            }
          } else if (connections.has(connection)) {
            setRooms(connection, said.rooms)
          }
        },
        leave: () => leave(connection),
      }
    },
  }
}

/** Reads one message; undefined if it isn't one. */
const read = (data: unknown) => {
  try {
    return Message.safeParse(JSON.parse(String(data))).data
  } catch {
    return undefined
  }
}

/** The WebSocket that whatever has voice devices holds, at `/voice/rooms`. */
export const voiceRoomRoutes = (rooms: VoiceRooms) =>
  new Hono().get(
    '/',
    upgradeWebSocket(() => {
      let connection: ReturnType<VoiceRooms['connect']> | undefined
      return {
        onOpen: (_, socket) => {
          connection = rooms.connect({
            send: (message) => socket.send(JSON.stringify(message)),
            close: () => socket.close(),
          })
        },
        onMessage: ({ data }, socket) => {
          const said = read(data)
          if (said) {
            connection?.hear(said)
          } else {
            socket.close(1008, 'Not a message this understands')
          }
        },
        onClose: () => connection?.leave(),
      }
    }),
  )
