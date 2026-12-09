import type { DecisionOption, ModelRef } from '@familiar-ai/client'

export type DecisionModelProps = {
  options: DecisionOption[]
  /** The one decisions run on; `null` for none. */
  value: ModelRef | null
  /** A model, or `null` for none. */
  onChange: (model: ModelRef | null) => void
  disabled?: boolean
}
