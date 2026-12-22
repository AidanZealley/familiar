import { useId } from 'react'
import { Select } from 'gencn'
import { defineBlock, useControl } from 'gencn/react'
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Select as Picker,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export const selectBlock = defineBlock(Select, function SelectBlock(block) {
  const { label, options = [], placeholder, disabled } = block.props
  const id = useId()
  const { value, set, problem } = useControl(block, 'value')

  return (
    <Field data-disabled={disabled} data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {/* `items` lets the trigger show the chosen option's label. */}
      <Picker
        items={options}
        value={value ?? null}
        disabled={disabled}
        onValueChange={(next: string | null) => {
          if (next !== null) set(next)
        }}
      >
        <SelectTrigger
          id={id}
          aria-invalid={problem !== undefined}
          className="w-full"
        >
          <SelectValue placeholder={placeholder ?? 'Choose…'} />
        </SelectTrigger>
        <SelectContent>
          {options.map(({ label: name, value: option }) => (
            <SelectItem key={option} value={option}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Picker>
    </Field>
  )
})
