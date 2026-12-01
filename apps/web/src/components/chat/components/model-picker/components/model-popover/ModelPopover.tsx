import { useRef } from 'react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { ModelChoiceProps } from '../../types'
import { ModelList } from '../model-list'
import { ModelName } from '../model-name'
import { ModelTrigger } from '../model-trigger'
import { ReasoningList } from '../reasoning-list'

/** Models and the current one's reasoning levels, side by side. */
export const ModelPopover = ({
  options,
  current,
  level,
  defaultLevel,
  onModelChange,
  onLevelChange,
}: ModelChoiceProps) => {
  const search = useRef<HTMLInputElement>(null)
  return (
    <Popover>
      <PopoverTrigger
        render={<ModelTrigger current={current} level={level} />}
      />
      <PopoverContent
        side="top"
        align="start"
        aria-label="Model and reasoning"
        // By touch, not the search box, which would raise the keyboard.
        initialFocus={(type) => type === 'touch' || search.current}
        className="h-80 max-h-(--available-height) w-136 max-w-(--available-width) flex-row gap-0 overflow-hidden p-0"
      >
        <ModelList
          options={options}
          value={current}
          onChange={onModelChange}
          search={search}
        />
        <div className="flex w-60 shrink-0 flex-col border-l">
          {/* Names the model, which may not be in the provider showing. */}
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b px-3">
            Reasoning
            <ModelName model={current} className="text-muted-foreground" />
          </div>
          <ReasoningList
            model={current}
            value={level}
            defaultLevel={defaultLevel}
            onChange={onLevelChange}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
