import { HandArrowUpIcon, HandGrabbingIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { cn } from 'cn'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import {
  takeOver,
  useComputerControl,
  useHandBack,
} from '@/lib/computer-control'
import { computerQuery, computerDetailQuery } from '@/lib/computers'
import type { TakeOverButtonProps } from './types'

/**
 * Takes over a part of the Familiar's computer, waking it if it sleeps, or
 * hands it back while this tab has it. Only for a computer that exists. Its
 * label stays the same while the part sleeps or wakes, as the screen says
 * that, so the button doesn't change size.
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
  const handBack = useHandBack()
  const elsewhere = control === 'off' && detail?.control?.[part] === 'person'
  const usable = status?.state === 'running' || status?.state === 'asleep'
  const label =
    control === 'held'
      ? 'Hand back'
      : elsewhere
        ? 'In use on another device'
        : 'Take over'

  return (
    <Button
      // A new key replays the animation.
      key={attention}
      variant={control === 'held' ? 'outline' : 'default'}
      size="sm"
      aria-busy={control === 'taking' || undefined}
      disabled={control === 'off' && (!usable || elsewhere)}
      onClick={() =>
        control === 'off'
          ? takeOver(familiar, part)
          : void handBack(familiar.id, part)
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
