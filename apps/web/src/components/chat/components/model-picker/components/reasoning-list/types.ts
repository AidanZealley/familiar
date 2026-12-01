import type { ModelOption, ModelThinkingLevel } from '@familiar-ai/client'

export type ReasoningListProps = {
  /** The model the levels are for. */
  model: ModelOption
  value: ModelThinkingLevel
  /** The level it runs at unless one is picked, marked "Default". */
  defaultLevel: ModelThinkingLevel
  onChange: (level: ModelThinkingLevel) => void
}
