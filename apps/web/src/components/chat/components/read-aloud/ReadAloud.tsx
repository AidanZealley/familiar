import { SpeakerHighIcon, SquareIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import { read, stopReading, useReading } from '@/lib/reading'
import { voiceQuery } from '@/lib/voice'
import type { ReadAloudProps } from './types'

/** Reads a reply aloud, then stops it. Absent without a voice service. */
export const ReadAloud = ({ id, text }: ReadAloudProps) => {
  const { data: voice } = useQuery(voiceQuery)
  const status = useReading((reading) =>
    reading.status !== 'idle' && reading.id === id ? reading.status : 'idle',
  )
  if (!voice) {
    return null
  }
  const label = status === 'idle' ? 'Read aloud' : 'Stop reading'
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      // Within the time's line, so a reply is no taller for it.
      className="-my-1 text-muted-foreground"
      aria-label={label}
      title={label}
      onClick={() => (status === 'idle' ? void read(id, text) : stopReading())}
    >
      {status === 'idle' ? (
        <SpeakerHighIcon />
      ) : status === 'loading' ? (
        <HourglassSpinner />
      ) : (
        <SquareIcon weight="fill" />
      )}
    </Button>
  )
}
