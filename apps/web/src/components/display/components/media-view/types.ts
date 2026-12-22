import type { FamiliarSummary } from '@familiar-ai/client'
import type { Shown } from '../../types'

export type MediaViewProps = {
  media: Shown
  /** Whose it is: a card reads and runs that Familiar's tools. */
  familiar: FamiliarSummary
}
