import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerStatus } from '@familiar-ai/computer'

export type GiveComputerProps = {
  familiar: FamiliarSummary
  /** Its host's report, which says when computers are unavailable. */
  status: ComputerStatus | undefined
  /** Whether giving it one, or a change to it, is under way. */
  busy: boolean
  error: string | undefined
  onGive: () => void
}
