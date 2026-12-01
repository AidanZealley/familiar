import { useEffect, useRef, useState } from 'react'
import { transcribe } from '@/lib/voice'

/** Where dictating has got to: nothing, or the one recording under way. */
export type Dictation =
  | { status: 'idle' }
  /** Asking for the microphone. */
  | { status: 'starting' }
  | { status: 'recording' }
  | { status: 'transcribing' }
  /** `recording` is what can be tried again, if it got that far. */
  | { status: 'failed'; message: string; recording?: Blob }

/** Speech needs no more, and it keeps long recordings small. */
const BITS_PER_SECOND = 32_000

/**
 * Dictating into the draft. Each attempt, from asking for the microphone to
 * its words arriving, has one signal; aborting it releases the microphone
 * and drops whatever is still to come. `onWords` is given what was said.
 */
export const useDictation = (
  names: readonly string[],
  onWords: (words: string) => void,
) => {
  const [dictation, setDictation] = useState<Dictation>({ status: 'idle' })
  const attempt = useRef<AbortController>(undefined)
  const recorder = useRef<MediaRecorder>(undefined)

  useEffect(() => () => attempt.current?.abort(), [])

  const begin = () => {
    attempt.current?.abort()
    attempt.current = new AbortController()
    return attempt.current.signal
  }

  const send = async (recording: Blob, signal: AbortSignal) => {
    setDictation({ status: 'transcribing' })
    try {
      const words = await transcribe(recording, names, signal)
      if (signal.aborted) {
        return
      }
      if (words) {
        onWords(words)
        setDictation({ status: 'idle' })
      } else {
        setDictation({ status: 'failed', message: 'No words were heard.' })
      }
    } catch (error) {
      if (!signal.aborted) {
        setDictation({
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
          recording,
        })
      }
    }
  }

  const start = async () => {
    const signal = begin()
    setDictation({ status: 'starting' })
    let stream: MediaStream
    try {
      stream = await microphone()
    } catch (error) {
      if (!signal.aborted) {
        setDictation({ status: 'failed', message: refusalOf(error) })
      }
      return
    }
    const release = () => stream.getTracks().forEach((track) => track.stop())
    if (signal.aborted) {
      release()
      return
    }

    const chunks: Blob[] = []
    const recording = new MediaRecorder(stream, {
      audioBitsPerSecond: BITS_PER_SECOND,
    })
    recording.ondataavailable = ({ data }) => chunks.push(data)
    // However it ends: Stop, the microphone unplugged, or the attempt aborted.
    recording.onstop = () => {
      release()
      if (!signal.aborted) {
        void send(new Blob(chunks, { type: recording.mimeType }), signal)
      }
    }
    signal.addEventListener('abort', () => {
      if (recording.state !== 'inactive') {
        recording.stop()
      }
    })
    recorder.current = recording
    recording.start()
    setDictation({ status: 'recording' })
  }

  return {
    dictation,
    start: () => void start(),
    /** Ends the recording, to be transcribed. */
    stop: () => {
      if (recorder.current?.state === 'recording') {
        recorder.current.stop()
      }
    },
    retry: (recording: Blob) => void send(recording, begin()),
    /** Drops the attempt, whatever it has got to. */
    cancel: () => {
      attempt.current?.abort()
      setDictation({ status: 'idle' })
    },
  }
}

const microphone = () => {
  // Absent on a page that isn't served over HTTPS or from this machine.
  if (!navigator.mediaDevices) {
    throw new Error('Dictation needs a secure (HTTPS) connection.')
  }
  return navigator.mediaDevices.getUserMedia({ audio: true })
}

const refusalOf = (error: unknown) => {
  switch (error instanceof Error ? error.name : undefined) {
    case 'NotAllowedError':
      return 'Allow the microphone in your browser to dictate.'
    case 'NotFoundError':
      return 'No microphone was found.'
    default:
      return error instanceof Error ? error.message : String(error)
  }
}
