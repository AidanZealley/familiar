import type { Voice } from '@/lib/voice'

export type VoiceSelectProps = {
  voices: Voice[]
  /** A voice's ID, or null for the service's default. */
  value: string | null
  onChange: (voice: string | null) => void
  /** What each voice's sample says. */
  sample: string
  disabled?: boolean
}
