'use client'

import { useId } from 'react'
import { Slider } from 'gencn'
import { defineBlock, useDraftBinding, type BlockView } from 'gencn/react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Slider as Range } from '@/components/ui/slider'

/** Base UI reports one thumb's value as a number or a one-item list. */
const single = (value: number | readonly number[]) =>
  Array.isArray(value) ? (value[0] ?? 0) : (value as number)

export const sliderBlock = defineBlock(Slider, (block) =>
  block.props.value === null ? (
    <Field data-disabled>
      <div className="flex items-baseline justify-between gap-2">
        <span>{block.props.label}</span>
        <span aria-label="Unavailable">—</span>
      </div>
      <div aria-hidden className="h-1 rounded-full bg-muted" />
    </Field>
  ) : (
    <SliderControl {...block} />
  ),
)

const SliderControl: BlockView<typeof Slider> = function SliderControl({
  props,
  bindings,
  emit,
}) {
  const id = useId()
  const min = props.min ?? 0
  const max = props.max ?? 100
  const disabled = props.disabled
  const { value, edit, commit, cancel } = useDraftBinding(
    props.value ?? min,
    bindings?.value,
  )

  return (
    <Field data-disabled={disabled}>
      <div className="flex items-baseline justify-between gap-2">
        <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
        <output
          htmlFor={id}
          className="text-sm text-muted-foreground tabular-nums"
        >
          {value}
          {props.unit}
        </output>
      </div>
      <Range
        id={id}
        min={min}
        max={max}
        step={props.step ?? 1}
        value={[value]}
        disabled={disabled}
        onValueChange={(next) => edit(single(next))}
        onValueCommitted={(next, { event }) => {
          if (
            disabled ||
            event.type === 'pointercancel' ||
            event.type === 'touchcancel'
          ) {
            cancel()
            return
          }
          commit(single(next))
          emit('change')
        }}
      />
    </Field>
  )
}
