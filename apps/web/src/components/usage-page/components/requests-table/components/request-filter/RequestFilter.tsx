import { CaretDownIcon } from '@phosphor-icons/react'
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
import type { RequestFilterProps } from './types'

/** One filter of the requests: all of them, or one option. */
export const RequestFilter = ({
  label,
  icon: Icon,
  all,
  options,
  value,
  onChange,
}: RequestFilterProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={<Button variant="outline" size="sm" aria-label={label} />}
    >
      <Icon />
      {options.find((option) => option.value === value)?.label ?? all}
      <CaretDownIcon />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-48">
      <DropdownMenuGroup>
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          <DropdownMenuRadioItem value="all">{all}</DropdownMenuRadioItem>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
)
