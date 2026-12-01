import type { ModelOption, ModelThinkingLevel } from '@familiar-ai/client'

/** What the popover and the drawer each lay out. */
export type ModelChoiceProps = {
  options: ModelOption[]
  /** The model in use. */
  current: ModelOption
  level: ModelThinkingLevel
  /** The level `current` runs at unless one is picked. */
  defaultLevel: ModelThinkingLevel
  onModelChange: (option: ModelOption) => void
  onLevelChange: (level: ModelThinkingLevel) => void
}
