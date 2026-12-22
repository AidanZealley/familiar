'use client'

import { useId, useState } from 'react'
import { Slider } from 'gencn'
import { defineBlock, useControl } from 'gencn/react'
import { Field, FieldTitle } from '@/components/ui/field'
import { Slider as Range } from '@/components/ui/slider'

/** Base UI reports one thumb's value as a number or a one-item list. */
const single = (value: number | readonly number[]) =>
  typeof value === 'number' ? value : (value[0] ?? 0)

export const sliderBlock = defineBlock(Slider, function SliderBlock(block) {
  const { props } = block
  const id = useId()
  const { value, set, problem } = useControl(block, 'value')
  // Where the thumb is while it's held, whatever the source says meanwhile.
  const [held, setHeld] = useState<number>()
  const min = props.min ?? 0
  const unknown = value === null || value === undefined
  const disabled = unknown || props.disabled
  const position = unknown ? min : (held ?? value)

  return (
    <Field data-disabled={disabled} data-invalid={problem !== undefined}>
      <div className="flex items-baseline justify-between gap-2">
        <FieldTitle id={id}>{props.label}</FieldTitle>
        <output className="text-sm text-muted-foreground tabular-nums">
          {unknown ? '—' : `${position}${props.unit ?? ''}`}
        </output>
      </div>
      <Range
        aria-labelledby={id}
        min={min}
        max={props.max ?? 100}
        step={props.step ?? 1}
        value={[position]}
        disabled={disabled}
        onValueChange={(next) => setHeld(single(next))}
        onValueCommitted={(next, { event }) => {
          setHeld(undefined)
          const cancelled =
            event.type === 'pointercancel' || event.type === 'touchcancel'
          if (!cancelled && !disabled) set(single(next))
        }}
      />
    </Field>
  )
})
