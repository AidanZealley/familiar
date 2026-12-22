import type { Connected } from '@familiar-ai/client'
import { createStore } from 'zustand/vanilla'

/** Long enough to switch away and back without reconnecting. */
export const HIDDEN_MS = 3 * 60_000

/**
 * Whether anyone may be looking at `page`: false once it has been hidden for
 * `HIDDEN_MS`, true again as soon as it's shown. Every stream the app holds
 * follows it, so a forgotten tab doesn't keep a host awake.
 */
export function pagePresence(
  page: Pick<Document, 'visibilityState' | 'addEventListener'>,
): Connected {
  const present = createStore<boolean>(() => true)
  let hidden: { at: number; timer: ReturnType<typeof setTimeout> } | undefined
  const leave = () => present.setState(false, true)
  const change = () => {
    if (page.visibilityState === 'hidden') {
      hidden ??= { at: Date.now(), timer: setTimeout(leave, HIDDEN_MS) }
      return
    }
    if (hidden) {
      clearTimeout(hidden.timer)
      // A frozen page's timer never ran, and its streams may be dead.
      if (Date.now() - hidden.at >= HIDDEN_MS) {
        leave()
      }
      hidden = undefined
    }
    present.setState(true, true)
  }
  page.addEventListener('visibilitychange', change)
  change()
  return present
}
