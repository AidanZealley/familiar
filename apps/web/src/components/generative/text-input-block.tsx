'use client'

import { useId } from 'react'
import { TextInput } from 'gencn'
import { defineBlock, useBoundProp } from 'gencn/react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

export const textInputBlock = defineBlock(
  TextInput,
  function TextInputBlock({ props, bindings }) {
    const id = useId()
    const [value, write] = useBoundProp(props.value, bindings?.value)
    return (
      <Field data-disabled={props.disabled}>
        <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
        <Input
          id={id}
          value={value}
          placeholder={props.placeholder}
          disabled={props.disabled}
          onChange={(event) => write(event.currentTarget.value)}
        />
      </Field>
    )
  },
)
