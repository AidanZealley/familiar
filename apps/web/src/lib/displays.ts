import { queryOptions } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type {
  Display,
  DisplaysList,
  DisplayState,
  DisplayView,
} from './display-types'
import { check } from './http'

const send = async (path: string, method: 'PUT' | 'DELETE', body?: unknown) =>
  check(
    await fetch(`/api/displays/${path}`, {
      method,
      ...(body !== undefined && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    }),
  )

/** Adds a screen, or changes what a display is called. */
export const saveDisplay = (
  id: string,
  about: Pick<Display, 'name' | 'location'>,
) => send(id, 'PUT', about)

export const removeDisplay = (id: string) => send(id, 'DELETE')

/** Points a display at something. Its screen hears of it from the daemon. */
export const showOnDisplay = (id: string, view: DisplayView) =>
  send(`${id}/view`, 'PUT', view)

/** Longer than the daemon takes to say how it went, so only losing it gets here. */
const TALK_MS = 20_000

/**
 * Has something in a display's room listen, for `familiar`, which the person
 * sees on it. Settles once it's listening, or fails with why it isn't, in
 * words to show.
 */
export const talkFromDisplay = async (id: string, familiar: number) => {
  let response: Response
  try {
    response = await fetch(`/api/displays/${id}/talk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ familiar }),
      signal: AbortSignal.timeout(TALK_MS),
    })
  } catch {
    throw new Error("Can't reach Familiar.")
  }
  await check(response)
}

/**
 * The home's displays, and open screens waiting to be added: polled while
 * Settings shows them, since screens come and go. Null where nothing serves
 * them.
 */
export const displaysQuery = queryOptions({
  queryKey: ['displays'],
  queryFn: async (): Promise<DisplaysList | null> => {
    const response = await fetch('/api/displays')
    if (response.status === 404) {
      return null
    }
    await check(response)
    return (await response.json()) as DisplaysList
  },
})

const ID_KEY = 'familiar-display'

/** This screen's ID: made once, then kept in its browser. */
const screenId = () => {
  const kept = localStorage.getItem(ID_KEY)
  if (kept) {
    return kept
  }
  // Not `randomUUID`, which a page over plain HTTP doesn't have.
  const id = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  localStorage.setItem(ID_KEY, id)
  return id
}

const RETRY_MS = 3000

/**
 * What this screen shows, as the daemon says, and undefined until it has;
 * and whether something in its room can listen.
 * Opening the stream is what offers a new screen in Settings.
 */
export const useScreen = () => {
  const [state, setState] = useState<DisplayState>()
  const [canTalk, setCanTalk] = useState(false)

  useEffect(() => {
    let events: EventSource
    let retry: ReturnType<typeof setTimeout> | undefined
    const open = () => {
      events = new EventSource(`/api/displays/${screenId()}/events`)
      events.onmessage = ({ data }) => setState(JSON.parse(data))
      events.addEventListener('talk', ({ data }) =>
        setCanTalk(JSON.parse(data)),
      )
      events.onerror = () => {
        // It reconnects by itself, but gives up on an error's answer, such
        // as a proxy's while the daemon restarts.
        if (events.readyState === EventSource.CLOSED) {
          retry = setTimeout(open, RETRY_MS)
        }
      }
    }
    open()
    return () => {
      clearTimeout(retry)
      events.close()
    }
  }, [])

  return { state, canTalk }
}
