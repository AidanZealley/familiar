import type { ModelOption, ModelThinkingLevel } from '@familiar-ai/client'
import type { ComponentProps } from 'react'
import type { InputGroupButton } from '@/components/ui/input-group'

export type ModelTriggerProps = ComponentProps<typeof InputGroupButton> & {
  current: ModelOption
  level: ModelThinkingLevel
}
