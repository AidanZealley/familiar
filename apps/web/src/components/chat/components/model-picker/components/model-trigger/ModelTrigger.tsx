import { InputGroupButton } from '@/components/ui/input-group'
import { LEVEL_NAMES } from '@/lib/models'
import { ModelName } from '../model-name'
import { ProviderIcon } from '../provider-icon'
import type { ModelTriggerProps } from './types'

/** The model and level in use, as the composer's button to change them. */
export const ModelTrigger = ({
  current,
  level,
  ...props
}: ModelTriggerProps) => (
  <InputGroupButton size="sm" className="min-w-0 shrink gap-2" {...props}>
    <ProviderIcon provider={current.model.provider} />
    <ModelName model={current} />
    <span className="shrink-0 opacity-70">{LEVEL_NAMES[level]}</span>
  </InputGroupButton>
)
