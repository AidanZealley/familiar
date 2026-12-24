import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerPart } from '@familiar-ai/computer'
import { useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { toast } from '@/components/ui/toast'
import { computerDetailQuery, partSocketUrl } from './computers'

/**
 * Whether this tab has a part of a Familiar's computer: not, waking it and asking
 * for it, or held, so what's typed and clicked on its screen reaches it.
 */
export type ControlState = 'off' | 'taking' | 'held'

/** Longer than the server's ping interval (5 s) with nothing heard: the server has gone. */
const SILENT_MS = 15_000

type Control = {
  state: Exclude<ControlState, 'off'>
  /**
   * Ends it now, once: input stops at once, before the socket has finished
   * closing. With why, it ended by itself and says so; without, this tab
   * handed back.
   */
  end: (why?: string) => void
}

/**
 * The control socket of each part of a Familiar's computer in this tab, the
 * one owner of whether the tab has control: control lasts exactly as long as
 * its socket. Every view of the screen reads it.
 */
const controls = new Map<string, Control>()
const keyOf = (familiar: FamiliarSummary['id'], part: ComputerPart) =>
  `${familiar} ${part}`
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

/**
 * Takes over a part of `familiar`'s computer, waking it if it sleeps, until
 * it's handed back, the tab closes or the connection drops. Says why in a
 * toast if it's refused or ends by itself.
 */
export function takeOver(familiar: FamiliarSummary, part: ComputerPart) {
  const key = keyOf(familiar.id, part)
  if (controls.has(key)) {
    return
  }
  const socket = new WebSocket(partSocketUrl(familiar.id, part, 'control'))
  let silence: ReturnType<typeof setTimeout> | undefined
  const control: Control = {
    state: 'taking',
    end: (why) => {
      if (controls.get(key) !== control) {
        return
      }
      clearTimeout(silence)
      controls.delete(key)
      changed()
      // A dead connection may take a while to close: it's over already.
      socket.close()
      if (why === undefined) {
        return
      }
      if (control.state === 'taking') {
        toast.add({
          type: 'error',
          title: `Couldn't take over ${familiar.name}'s ${part}.`,
          description: why,
        })
      } else {
        toast.add({
          title: `${familiar.name} has the ${part} back.`,
          description: why,
        })
      }
    },
  }
  controls.set(key, control)
  changed()

  const lost = 'The connection was lost.'
  const heard = () => {
    clearTimeout(silence)
    silence = setTimeout(() => control.end(lost), SILENT_MS)
  }
  heard()
  socket.addEventListener('message', ({ data }) => {
    // Nothing more once it's over, such as a `held` after cancelling.
    if (controls.get(key) !== control) {
      return
    }
    heard()
    if (data === 'held') {
      control.state = 'held'
      changed()
    } else {
      // Any answer keeps the server's check that this tab is still here.
      socket.send('pong')
    }
  })
  socket.addEventListener('close', ({ code, reason }) =>
    control.end(((code === 1000 || code >= 4000) && reason) || lost),
  )
}

/** Hands a part of a Familiar's computer back, if this tab has it or is taking it. */
export function useHandBack() {
  const queryClient = useQueryClient()
  return async (familiar: FamiliarSummary['id'], part: ComputerPart) => {
    controls.get(keyOf(familiar, part))?.end()
    // What was last read says a person has it, which was this tab.
    const { queryKey } = computerDetailQuery(familiar)
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData(
      queryKey,
      (read) =>
        read && { ...read, control: { ...read.control, [part]: 'returned' } },
    )
  }
}

// Leaving the page hands back at once, rather than when the server notices.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    for (const control of controls.values()) {
      control.end()
    }
  })
}

/** Whether this tab has the part of `familiar`'s computer. */
export const useComputerControl = (
  familiar: FamiliarSummary['id'] | undefined,
  part: ComputerPart,
) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    (): ControlState =>
      familiar === undefined
        ? 'off'
        : (controls.get(keyOf(familiar, part))?.state ?? 'off'),
  )
