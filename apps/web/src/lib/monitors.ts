import type { Monitor } from '@familiar-ai/client'
import { useCallback, useSyncExternalStore } from 'react'
import { familiarStreams } from './familiar'
import { useStream } from './streams'

/**
 * A Familiar's monitor, live from its stream, opened while something shows
 * it: undefined until the stream has its monitors, null once it's gone.
 */
export function useMonitor(
  familiar: number,
  id: string,
): Monitor | null | undefined {
  const store = useStream(familiarStreams, familiar)
  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? (() => {}),
    [store],
  )
  return useSyncExternalStore(subscribe, () => {
    const monitors = store?.getState().monitors
    return monitors === undefined ? undefined : (monitors?.monitors[id] ?? null)
  })
}
