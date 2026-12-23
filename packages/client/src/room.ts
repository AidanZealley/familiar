import type { RoomActivity, RoomJobs } from '@familiar-ai/core/http'
import { createStore } from 'zustand/vanilla'
import { createApi, roomCommands } from './commands.ts'
import type { Connection } from './events.ts'
import { createLive, type Live } from './live.ts'
import { createLog, type LogState } from './log.ts'
import type { TranscriptGap } from './transcript.ts'
import { fetchOf, openMirror, type Store, type StoreOptions } from './mirror.ts'

/** What a room's stream has sent, as plain data, with its transcript. */
export type RoomState = LogState & {
  connection: Connection
  /** The background jobs under way for the room, live. */
  jobs: RoomJobs | null | undefined
}

export type RoomStore = Store<RoomState> &
  Omit<ReturnType<typeof roomCommands>, 'history'> & {
    /**
     * Loads the page before the transcript's start, while its `earlier` is
     * true; rejects if that fails, so its caller shows the failure.
     */
    loadOlder(): Promise<void>
    /**
     * Loads the next page of entries missing at `gap`, a transcript item's
     * gap; rejects if that fails, so its caller shows the failure.
     */
    loadGap(gap: TranscriptGap): Promise<void>
    /**
     * Hears a source's value as one of the room's Familiars reads it, then
     * each change, until the returned function is called. It says when the
     * value is unknown, such as with no connection, and recovers by itself.
     * Everything watched shares one stream, open only while something is.
     */
    watch: Live['watch']
  }

/**
 * A live mirror of one room: its log, its turns and background jobs in
 * progress and the transcript a chat UI draws, with posting and Stop. Commands
 * behave as the workspace store's.
 *
 * @param baseUrl Where the HTTP API is mounted: `/api`, or a full URL.
 * @param room The room's ID, such as from `familiars.dm` or `rooms.list`.
 */
export function createRoomStore(
  baseUrl: string,
  room: number,
  options: StoreOptions = {},
): RoomStore {
  const fetch = fetchOf(options)
  const { history, ...commands } = roomCommands(
    createApi(baseUrl, fetch),
    room,
    baseUrl,
    options.fetch,
  )
  const store = createStore<RoomState>()(() => ({
    connection: 'connecting',
    view: undefined,
    turns: undefined,
    jobs: undefined,
    transcript: undefined,
  }))
  const { setState: set, getState: get } = store
  // The log owns the view, turns and the transcript derived from them.
  const log = createLog(set, get, history)
  const events = `${baseUrl}/rooms/${room}/events`
  const mirror = openMirror(
    // A reconnect continues from the transcript's newest entry.
    () => {
      const from = log.resume()?.from
      return from === undefined ? events : `${events}?from=${from}`
    },
    fetch,
    store,
    (name, value) =>
      name === 'turns'
        ? log.turns(value as RoomActivity | null)
        : { [name]: value },
  )
  mirror.on('view', (view) => set(log.receive(view)))
  mirror.on('ops', (ops) => set(log.apply(ops)))

  const live = createLive(`${baseUrl}/rooms/${room}/live/events`, fetch)

  return {
    ...mirror.readable,
    disconnect: () => {
      mirror.readable.disconnect()
      live.disconnect()
    },
    ...commands,
    watch: live.watch,
    loadOlder: log.loadOlder,
    loadGap: log.loadGap,
  }
}
