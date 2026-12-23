import { useMutation } from '@tanstack/react-query'
import { useEffect } from 'react'
import { talkFromDisplay } from '@/lib/displays'
import type { Mood } from './types'

/** About as long as a voice device waits for someone to speak. */
const LISTENING_MS = 15_000
/** Long enough to read why it didn't. */
const FAILED_MS = 6000

/** The Talk key: what it's doing, and pressing it. */
export type Talk = {
  state: 'idle' | 'starting' | 'listening' | 'failed'
  /** What to say of that, unless there's nothing to. */
  words?: string
  onTalk: () => void
}

/**
 * Speaking to `familiar`, which is on `display`, without a wake word, through a voice
 * device in the same room; undefined where none can listen.
 */
export const useTalk = (
  display: string,
  familiar: number,
  canTalk: boolean,
  mood: Mood,
): Talk | undefined => {
  const { mutate, reset, status, error } = useMutation({
    mutationFn: () => talkFromDisplay(display, familiar),
    // Never held back to be sent later, when nobody's there to speak.
    networkMode: 'always',
  })

  useEffect(() => {
    if (status === 'success' && mood !== 'idle') {
      // It has heard, as the Familiar's working on it.
      reset()
    } else if (status === 'success' || status === 'error') {
      const timer = setTimeout(
        reset,
        status === 'success' ? LISTENING_MS : FAILED_MS,
      )
      return () => clearTimeout(timer)
    }
  }, [status, mood, reset])

  // One that fails as the device goes still says so.
  if (!canTalk && status === 'idle') {
    return undefined
  }
  const onTalk = () => mutate()
  switch (status) {
    case 'pending':
      return { state: 'starting', words: 'Starting…', onTalk }
    case 'success':
      return { state: 'listening', words: 'Listening', onTalk }
    case 'error':
      return { state: 'failed', words: error.message, onTalk }
    case 'idle':
      return { state: 'idle', onTalk }
  }
}
