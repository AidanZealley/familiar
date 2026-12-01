import type { ModelThinkingLevel } from '@familiar-ai/client'
import { BrainIcon, CaretDownIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LEVEL_NAMES } from '@/lib/models'
import type { ReasoningSelectProps } from './types'

/** A reasoning level, picked from the ones a model supports. */
export const ReasoningSelect = ({
  levels,
  value,
  defaultLevel,
  onChange,
  disabled,
}: ReasoningSelectProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={<Button variant="outline" />}
      disabled={disabled}
    >
      <BrainIcon />
      {LEVEL_NAMES[value]}
      <CaretDownIcon />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-48">
      <DropdownMenuGroup>
        <DropdownMenuLabel>Reasoning</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(level: ModelThinkingLevel) => onChange(level)}
        >
          {levels.map((level) => (
            <DropdownMenuRadioItem key={level} value={level}>
              {LEVEL_NAMES[level]}
              {level === defaultLevel && (
                <span className="ml-auto text-xs text-muted-foreground">
                  Default
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
)
