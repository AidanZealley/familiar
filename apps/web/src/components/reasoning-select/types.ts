import type { ModelThinkingLevel } from '@familiar-ai/client'

export type ReasoningSelectProps = {
  /** The levels the model supports. */
  levels: ModelThinkingLevel[]
  value: ModelThinkingLevel
  /** The level it runs at unless one is picked, marked "Default". */
  defaultLevel: ModelThinkingLevel
  onChange: (level: ModelThinkingLevel) => void
  disabled?: boolean
}
