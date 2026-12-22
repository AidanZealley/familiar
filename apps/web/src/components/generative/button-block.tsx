import { Button } from 'gencn'
import { defineBlock, useAction } from 'gencn/react'
import { Button as Pressable } from '@/components/ui/button'

export const buttonBlock = defineBlock(Button, function ButtonBlock(block) {
  const { props } = block
  const { run, running, problem } = useAction(block, 'press')
  return (
    <Pressable
      type="button"
      variant={props.variant ?? 'default'}
      disabled={props.disabled}
      // Not disabled while it runs, which would lose keyboard focus.
      aria-busy={running}
      aria-invalid={problem !== undefined}
      className="w-fit aria-busy:opacity-60"
      onClick={() => {
        if (!running) void run()
      }}
    >
      {props.label}
    </Pressable>
  )
})
