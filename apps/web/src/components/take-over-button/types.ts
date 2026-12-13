import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerPart } from '@familiar-ai/computer'

export type TakeOverButtonProps = {
  familiar: FamiliarSummary
  part: ComputerPart
  /** Changing it plays the button's attention animation once. */
  attention?: number
  className?: string
}
