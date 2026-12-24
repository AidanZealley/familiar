import { useSyncExternalStore } from 'react'
import { toast } from '@/components/ui/toast'
import { speech, type SpeechRequest } from './voice'

/**
 * The one thing being said aloud, so starting another stops it. This module
 * is its only writer: `say` and `stop` change it, and so do its own fetch
 * and audio when they finish.
 */
type Saying = {
  key: string
  status: 'loading' | 'playing'
  stop: () => void
}

let saying: Saying | null = null
const listeners = new Set<() => void>()

const set = (next: Saying | null) => {
  saying = next
  for (const listener of listeners) {
    listener()
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Stops whatever is being said. */
export const stopSaying = () => saying?.stop()

/**
 * Says `request` aloud, stopping anything already being said. `key` names
 * what's saying it, such as a reply, so its button can show it. The audio
 * plays once it's all arrived.
 */
export function say(key: string, request: SpeechRequest) {
  stopSaying()
  const controller = new AbortController()
  const audio = new Audio()
  const current: Saying = {
    key,
    status: 'loading',
    stop: () => {
      controller.abort()
      audio.pause()
      URL.revokeObjectURL(audio.src)
      if (saying === current) {
        set(null)
      }
    },
  }
  set(current)
  audio.onended = current.stop
  speech(request, controller.signal)
    .then(async (blob) => {
      audio.src = URL.createObjectURL(blob)
      await audio.play()
      if (saying === current) {
        current.status = 'playing'
        set(current)
      }
    })
    .catch((error: Error) => {
      if (!controller.signal.aborted) {
        toast.add({ title: error.message || "Couldn't speak that." })
      }
      current.stop()
    })
}

/** What `key` is saying: nothing, or its audio loading or playing. */
export const useSaying = (key: string) =>
  useSyncExternalStore(subscribe, () =>
    saying?.key === key ? saying.status : null,
  )
