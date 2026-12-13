import { HandArrowUpIcon, HandGrabbingIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { cn } from 'cn'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import { handBack, takeOver, useComputerControl } from '@/lib/computer-control'
import { computerQuery, computerDetailQuery } from '@/lib/computers'
import type { TakeOverButtonProps } from './types'

/**
 * Takes over a part of the Familiar's computer, waking it if it sleeps, or hands it
 * back while this tab has it. Only for a computer that exists.
 */
export const TakeOverButton = ({
  familiar,
  part,
  attention = 0,
  className,
}: TakeOverButtonProps) => {
  const control = useComputerControl(familiar.id, part)
  const { data: status } = useQuery(computerQuery(familiar.id))
  const { data: detail } = useQuery(computerDetailQuery(familiar.id))
  const elsewhere = control === 'off' && detail?.control?.[part] === 'person'
  const usable = status?.state === 'running' || status?.state === 'asleep'
  const asleep =
    status?.state === 'asleep' ||
    (status?.state === 'running' && !status.awake.includes(part))
  const label =
    control === 'held'
      ? 'Hand back'
      : control === 'taking'
        ? 'Taking over…'
        : elsewhere
          ? 'In use on another device'
          : asleep
            ? 'Wake and take over'
            : 'Take over'

  return (
    <Button
      // A new key replays the animation.
      key={attention}
      variant={control === 'held' ? 'outline' : 'default'}
      size="sm"
      disabled={control === 'off' && (!usable || elsewhere)}
      onClick={() =>
        control === 'off'
          ? takeOver(familiar, part)
          : handBack(familiar.id, part)
      }
      className={cn(attention > 0 && 'animate-bounce', className)}
    >
      {control === 'held' ? (
        <HandArrowUpIcon />
      ) : control === 'taking' ? (
        <HourglassSpinner />
      ) : (
        <HandGrabbingIcon />
      )}
      {label}
    </Button>
  )
}
