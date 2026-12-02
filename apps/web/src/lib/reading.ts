import { toast } from 'sonner'
import { create } from 'zustand'

/** What's being read aloud, by ID: one thing at a time, app-wide. */
export type Reading =
  | { status: 'idle' }
  | { status: 'loading'; id: string }
  | { status: 'playing'; id: string }

export const useReading = create<Reading>(() => ({ status: 'idle' }))

const set = (reading: Reading) => useReading.setState(reading, true)

// One element, so a browser that lets it play once keeps letting it.
const audio = new Audio()
let attempt: AbortController | undefined

/** Stops whatever is being read. */
export function stopReading() {
  attempt?.abort()
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  set({ status: 'idle' })
}

/**
 * Reads the audio at `src` aloud as `id`, in place of anything being read.
 * The element streams it, so it starts as soon as the first words arrive.
 */
export function read(id: string, src: string) {
  stopReading()
  attempt = new AbortController()
  const { signal } = attempt
  set({ status: 'loading', id })
  audio.addEventListener('playing', () => set({ status: 'playing', id }), {
    signal,
  })
  // Its end, or a pause from outside the page, such as a headset's.
  for (const event of ['ended', 'pause']) {
    audio.addEventListener(event, stopReading, { signal })
  }
  audio.addEventListener(
    'error',
    () => {
      stopReading()
      toast.error("Couldn't read that aloud.", {
        description: 'Settings › Voice can test what went wrong.',
      })
    },
    { signal },
  )
  audio.src = src
  // Called within the tap, as Safari requires; it settles once it plays.
  audio.play().catch((error: unknown) => {
    // Stopping or starting another reading interrupts this one's play().
    if (!signal.aborted && (error as Error).name !== 'AbortError') {
      stopReading()
      toast.error("Couldn't read that aloud.")
    }
  })
}
