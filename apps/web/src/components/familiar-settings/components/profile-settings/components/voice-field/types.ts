import type { VoiceChoices } from '@/lib/voice'

export type VoiceFieldProps = {
  /** Unset while loading. */
  choices?: VoiceChoices
  /** The voice picked or saved, or null for the service's default. */
  value: string | null
  onChange: (voice: string | null) => void
  name: string
}
