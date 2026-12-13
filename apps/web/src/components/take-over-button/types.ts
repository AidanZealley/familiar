import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerPart } from '@familiar-ai/computer'

export type TakeOverButtonProps = {
  familiar: FamiliarSummary
  part: ComputerPart
  className?: string
}
