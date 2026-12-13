import {
  ArrowsOutIcon,
  DesktopTowerIcon,
  PictureInPictureIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ComputerScreen } from '@/components/computer-screen'
import { ComputerTabs } from '@/components/computer-tabs'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useComputerView, type ComputerView } from '@/lib/computer-view'
import { computerQuery, computerStates, useHasComputer } from '@/lib/computers'
import { TakeOverButton } from '@/components/take-over-button'
import { ComputerDetails } from './components/computer-details'
import { ControlBanner } from './components/control-banner'
import type { ComputerButtonProps } from './types'

/**
 * The Familiar's computer at a glance: an icon with its state's dot, which
 * opens its live screen, take over and details, from which the screen pops
 * out over the chat or goes full screen. Nothing while the Familiar has no computer.
 */
export const ComputerButton = ({ familiar }: ComputerButtonProps) => {
  const hasComputer = useHasComputer(familiar.id)
  const { data: status } = useQuery({
    ...computerQuery(familiar.id),
    enabled: hasComputer === true,
  })
  const [open, setOpen] = useState(false)
  const { part, show, showPart } = useComputerView()

  if (!hasComputer) {
    return null
  }
  const state = status && computerStates[status.state]
  const showView = (view: ComputerView) => {
    setOpen(false)
    show(view)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            className="relative"
            aria-label={`${familiar.name}'s computer${state ? `: ${state.label}` : ''}`}
          />
        }
      >
        <DesktopTowerIcon />
        {state && (
          <StatusDot
            tone={state.tone}
            onIcon
            className="absolute right-0.75 bottom-0.75 size-3.5"
          />
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-(--available-height) w-[min(24rem,calc(100vw-1rem))] gap-3 overflow-y-auto p-3"
      >
        <ComputerTabs
          familiar={familiar}
          part={part}
          onChange={showPart}
          className="w-full"
        />
        {/* The whole preview opens full screen; nothing on it reaches the
            computer. */}
        <div className="relative">
          <button
            type="button"
            aria-label="Full screen"
            onClick={() => showView('full')}
            className="group/preview relative block w-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ComputerScreen familiar={familiar} part={part} input={false} />
            <span
              aria-hidden
              className="absolute top-1.5 right-1.5 grid size-7 place-items-center bg-black/60 text-white group-hover/preview:bg-black/80"
            >
              <ArrowsOutIcon className="size-4" />
            </span>
          </button>
          <Button
            size="icon-sm"
            className="absolute top-1.5 right-10 bg-black/60 text-white hover:bg-black/80"
            aria-label="Pop out over the chat"
            onClick={() => showView('pop')}
          >
            <PictureInPictureIcon />
          </Button>
        </div>
        <ControlBanner familiar={familiar} part={part} />
        <TakeOverButton familiar={familiar} part={part} />
        <ComputerDetails familiar={familiar} status={status} />
      </PopoverContent>
    </Popover>
  )
}
