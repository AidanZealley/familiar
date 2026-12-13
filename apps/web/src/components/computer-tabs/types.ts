import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerPart } from '@familiar-ai/computer'

export type ComputerTabsProps = {
  familiar: FamiliarSummary
  part: ComputerPart
  onChange: (part: ComputerPart) => void
  className?: string
}
