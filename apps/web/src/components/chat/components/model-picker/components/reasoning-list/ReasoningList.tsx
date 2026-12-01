import { Radio } from '@base-ui/react/radio'
import type { ModelThinkingLevel } from '@familiar-ai/client'
import { CheckIcon } from '@phosphor-icons/react'
import { RadioGroup } from '@/components/ui/radio-group'
import { LEVEL_NAMES, shortName } from '@/lib/models'
import type { ReasoningListProps } from './types'

/** The reasoning levels a model supports, to pick one. */
export const ReasoningList = ({
  model,
  value,
  defaultLevel,
  onChange,
}: ReasoningListProps) => (
  <RadioGroup
    aria-label={`Reasoning for ${shortName(model)}`}
    value={value}
    onValueChange={(level: ModelThinkingLevel) => onChange(level)}
    className="no-scrollbar flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto overscroll-contain p-1"
  >
    {model.thinkingLevels.map((level) => (
      <Radio.Root
        key={level}
        value={level}
        className="flex shrink-0 cursor-default items-center justify-between gap-1 px-2 py-2.5 outline-none select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground max-md:px-3 max-md:py-3 max-md:text-sm"
      >
        {LEVEL_NAMES[level]}
        {level === value ? (
          <CheckIcon className="size-4 shrink-0" />
        ) : (
          level === defaultLevel && (
            <span className="text-muted-foreground">Default</span>
          )
        )}
      </Radio.Root>
    ))}
  </RadioGroup>
)
