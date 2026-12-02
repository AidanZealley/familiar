import type { UseMutationResult } from '@tanstack/react-query'
import type { VoiceState } from '@/lib/voice'

export type VoiceTestProps = {
  /** The saved setting, which the test tries. */
  voice: VoiceState
  /** The draft differs from what's saved, so a test wouldn't try it. */
  changed: boolean
  /** Says something, then hears it: what was heard. */
  test: UseMutationResult<string, Error, void>
}
