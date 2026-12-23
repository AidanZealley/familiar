import type { FamiliarSummary } from '@familiar-ai/client'

export type TurnOnEmailProps = {
  familiar: FamiliarSummary
  /** Whether turning it on is under way. */
  busy: boolean
  error: string | undefined
  onTurnOn: () => void
}
