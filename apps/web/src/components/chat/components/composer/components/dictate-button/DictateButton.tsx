import { MicrophoneIcon } from '@phosphor-icons/react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { InputGroupButton } from '@/components/ui/input-group'
import type { DictateButtonProps } from './types'

/** Starts a recording, then stops it, whose words join the draft. */
export const DictateButton = ({
  status,
  onStart,
  onStop,
}: DictateButtonProps) => {
  const recording = status === 'recording'
  const busy = status === 'starting' || status === 'transcribing'
  const label = recording
    ? 'Stop dictating'
    : status === 'transcribing'
      ? 'Transcribing'
      : 'Dictate'
  return (
    <InputGroupButton
      size="icon-sm"
      variant={recording ? 'destructive' : 'ghost'}
      className="size-8"
      aria-label={label}
      aria-pressed={recording}
      title={label}
      disabled={busy}
      onClick={recording ? onStop : onStart}
    >
      {busy ? (
        <HourglassSpinner className="size-4" />
      ) : (
        <MicrophoneIcon
          weight={recording ? 'fill' : 'regular'}
          className={recording ? 'animate-pulse' : undefined}
        />
      )}
    </InputGroupButton>
  )
}
