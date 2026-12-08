import type { SpeechRequest } from '@/lib/voice'

export type SpeakButtonProps = {
  /** Names what's said, so only this button shows it. */
  sayingKey: string
  request: SpeechRequest
  /** What the button says it speaks, for screen readers and its tooltip. */
  label: string
  className?: string
}
