import { useId } from 'react'
import { Switch } from 'gencn'
import { defineBlock, useControl } from 'gencn/react'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@/components/ui/field'
import { Switch as Toggle } from '@/components/ui/switch'

export const switchBlock = defineBlock(Switch, function SwitchBlock(block) {
  const { props } = block
  const id = useId()
  // A view binds on and off tools, or one that takes the value: never both.
  const { value, set, problem } = useControl(block, 'checked', (on) => [
    on ? 'turnOn' : 'turnOff',
    'change',
  ])
  const unknown = value === null || value === undefined
  const disabled = unknown || props.disabled

  return (
    <Field
      orientation="horizontal"
      data-disabled={disabled}
      data-invalid={problem !== undefined}
    >
      <FieldContent>
        <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
        {props.description && (
          <FieldDescription>{props.description}</FieldDescription>
        )}
      </FieldContent>
      {unknown ? (
        <span aria-label="Unavailable">—</span>
      ) : (
        <Toggle
          id={id}
          checked={value}
          aria-invalid={problem !== undefined}
          disabled={disabled}
          onCheckedChange={set}
        />
      )}
    </Field>
  )
})
