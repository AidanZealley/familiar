import { Link } from '@tanstack/react-router'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field'
import { VoiceSelect } from '../voice-select'
import type { VoiceFieldProps } from './types'

/** To Settings › Voice, in place of this dialog. */
const voiceSettingsLink = (
  <Link
    to="."
    search={(prev) => ({ ...prev, dialog: 'settings', category: 'voice' })}
    state={(prev) => prev}
    replace
  >
    Settings › Voice
  </Link>
)

/**
 * A Familiar's voice. Always there, so the form doesn't move: a placeholder
 * the dropdown's size while it loads, and where there's no working voice
 * service, what to do about it.
 */
export const VoiceField = ({
  choices,
  value,
  onChange,
  name,
}: VoiceFieldProps) => (
  <Field>
    <FieldLabel>Voice</FieldLabel>
    <FieldDescription>How {name} sounds read aloud.</FieldDescription>
    {!choices ? (
      <div aria-hidden className="h-8 w-40 animate-pulse bg-muted" />
    ) : choices.kind === 'ready' ? (
      <VoiceSelect
        voices={choices.voices}
        value={value}
        onChange={onChange}
        sample={`Hi, I'm ${name}.`}
      />
    ) : choices.kind === 'broken' ? (
      <FieldError>
        {choices.problem ?? 'The voice service isn’t working.'} Check it in{' '}
        {voiceSettingsLink}.
      </FieldError>
    ) : (
      <div className="flex min-h-8 items-center text-sm text-muted-foreground">
        <p>
          {choices.kind === 'off' ? (
            <>
              To give {name} a voice, choose a voice service in{' '}
              {voiceSettingsLink}.
            </>
          ) : (
            'Voice isn’t available here.'
          )}
        </p>
      </div>
    )}
  </Field>
)
