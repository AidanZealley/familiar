import { SpeakerHighIcon, StopIcon } from '@phosphor-icons/react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import { say, stopSaying, useSaying } from '@/lib/speech'
import type { SpeakButtonProps } from './types'

/** Says something aloud, or stops it while it's being said. */
export const SpeakButton = ({
  sayingKey,
  request,
  label,
  className,
}: SpeakButtonProps) => {
  const saying = useSaying(sayingKey)

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={className}
      aria-label={saying ? 'Stop' : label}
      title={saying ? 'Stop' : label}
      onClick={() => (saying ? stopSaying() : say(sayingKey, request))}
    >
      {saying === 'loading' ? (
        <HourglassSpinner />
      ) : saying === 'playing' ? (
        <StopIcon />
      ) : (
        <SpeakerHighIcon />
      )}
    </Button>
  )
}
