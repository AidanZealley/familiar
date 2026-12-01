import { toast } from 'sonner'
import { create } from 'zustand'
import { speak } from './voice'

/** What's being read aloud, by ID: one thing at a time, app-wide. */
export type Reading =
  | { status: 'idle' }
  | { status: 'loading'; id: string }
  | { status: 'playing'; id: string }

export const useReading = create<Reading>(() => ({ status: 'idle' }))

const set = (reading: Reading) => useReading.setState(reading, true)

/** A moment of silence, as a WAV. */
const SILENCE =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='

// One element, so a browser that lets it play once keeps letting it.
const audio = new Audio()
let attempt: AbortController | undefined

/** Stops whatever is being read. */
export function stopReading() {
  attempt?.abort()
  audio.pause()
  set({ status: 'idle' })
}

/** Reads `markdown` aloud as `id`, in place of anything being read. */
export async function read(id: string, markdown: string) {
  stopReading()
  attempt = new AbortController()
  const { signal } = attempt
  set({ status: 'loading', id })
  // Safari only plays what a tap started, and the speech arrives after it.
  audio.src = SILENCE
  void audio.play().catch(() => {})

  let url: string | undefined
  try {
    // The parser is only needed here.
    const { speakable } = await import('./speakable')
    const speech = await speak(speakable(markdown), signal)
    signal.throwIfAborted()
    url = URL.createObjectURL(speech)
    signal.addEventListener('abort', () => URL.revokeObjectURL(url!))
    audio.src = url
    await audio.play()
    signal.throwIfAborted()
    set({ status: 'playing', id })
    // Its end, or a pause from outside the page, such as a headset's.
    for (const event of ['ended', 'pause', 'error']) {
      audio.addEventListener(event, stopReading, { signal })
    }
  } catch (error) {
    if (!signal.aborted) {
      stopReading()
      toast.error(
        error instanceof Error ? error.message : "Couldn't read that aloud.",
      )
    }
  }
}
