import { useCallback, useState, useTransition } from 'react'
import { Tooltip } from '@base-ui/react/tooltip'
import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import type { Args, OnAction, OnRead } from 'gencn'
import { useGencnView } from 'gencn/react'
import type { JsonObject } from '@familiar-ai/client'
import { useRoomStore } from '@familiar-ai/client/react'
import { blocks } from '@/cards/blocks'
import { ToolApproval } from '@/components/chat/components/tool-approval'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import { cn } from 'cn'
import type { GenerativeCardProps } from './types'
import { cardStatus } from './wording'

/** A card's args come from its JSON spec and state, so they're JSON. */
const json = (args: Args) => args as JsonObject

type PendingApproval = {
  tool: string
  args: JsonObject
  answer: (approved: boolean) => void
}

/**
 * A card a Familiar showed. Its controls run the Familiar's tools for the
 * person through the room (`tools.run`); a card with a refresh reads again
 * (`tools.read`) each time it comes on screen and on Refresh. A tool that's
 * gone, a failed read or a card this app can't draw shows as no longer
 * available.
 */
export const GenerativeCard = ({
  spec,
  familiar,
  card,
}: GenerativeCardProps) => {
  const room = useRoomStore()
  // Its identity as primitives, so the callbacks stay put across renders.
  const entry = card?.entry
  const call = card?.call
  const [approval, setApproval] = useState<PendingApproval | null>(null)
  const onAction = useCallback<OnAction>(
    async (tool, args, { signal }) => {
      const request = {
        tool,
        args: json(args),
        ...(entry !== undefined &&
          call !== undefined && { card: { entry, call } }),
      }
      const result = await room.tools.run(familiar, request)
      if (result.outcome !== 'ask') {
        return result
      }
      if (signal.aborted) {
        return { outcome: 'declined' }
      }

      // The hook admits one action at a time and aborts its signal on unmount.
      const approved = await new Promise<boolean>((resolve) => {
        const decline = () => answer(false)
        const answer = (approved: boolean) => {
          signal.removeEventListener('abort', decline)
          setApproval(null)
          resolve(approved)
        }
        signal.addEventListener('abort', decline, { once: true })
        setApproval({ tool, args: request.args, answer })
      })
      if (!approved || signal.aborted) {
        return { outcome: 'declined' }
      }
      const run = await room.tools.run(familiar, { ...request, approved: true })
      return run.outcome === 'ask'
        ? { outcome: 'failed', message: 'The tool still requires approval.' }
        : run
    },
    [room, familiar, entry, call],
  )
  const onRead = useCallback<OnRead>(
    async (tool, args) => {
      const read = await room.tools.read(familiar, { tool, args: json(args) })
      if (read.outcome === 'read') {
        return read.text
      }
      throw new Error(read.outcome === 'failed' ? read.message : read.outcome)
    },
    [room, familiar],
  )
  const [refreshPaused, setRefreshPaused] = useState(false)
  const { view, ref, phase, reads, refresh, refreshIntervalsMs } = useGencnView(
    spec,
    {
      blocks,
      minRefreshIntervalMs: 500,
      refreshPaused,
      onAction,
      onRead,
    },
  )

  const [manualRefreshPending, startManualRefresh] = useTransition()
  const intervals = [
    ...new Set(
      refreshIntervalsMs?.filter((interval) => interval !== undefined),
    ),
  ]
  const cadence = intervals
    .map((interval) =>
      interval < 1_000 ? `${interval} ms` : `${interval / 1_000} s`,
    )
    .join(', ')
  const failedRead = reads.find((read) => read.kind === 'failed')
  const status =
    cardStatus(phase) ??
    (manualRefreshPending
      ? 'Updating…'
      : failedRead
        ? 'Refresh failed. Showing last values.'
        : undefined)
  const busy = phase.kind === 'running' || manualRefreshPending
  return (
    <div ref={ref} className="flex max-w-md flex-col gap-2">
      <div className="relative">
        <div className={cn(phase.kind === 'unavailable' && 'opacity-40')}>
          {view ?? <div className="h-24 border border-dashed" />}
        </div>
        {phase.kind === 'unavailable' && (
          <div className="absolute inset-0 grid place-content-center gap-2 text-sm text-muted-foreground">
            <p>No longer available</p>
          </div>
        )}
      </div>
      {(status || refresh) && phase.kind !== 'unavailable' && (
        <div className="flex min-h-6 items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            {cadence && (
              <Tooltip.Root>
                <Tooltip.Trigger
                  type="button"
                  onClick={() => setRefreshPaused((paused) => !paused)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-sm focus-visible:outline-2',
                    refreshPaused
                      ? 'text-muted-foreground'
                      : 'text-emerald-700 dark:text-emerald-400',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-current"
                  />
                  {refreshPaused ? 'Paused' : 'Live'}
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Positioner
                    side="top"
                    sideOffset={6}
                    className="z-50"
                  >
                    <Tooltip.Popup className="rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md">
                      {refreshPaused
                        ? 'Resume updates every '
                        : 'Updates every '}
                      {cadence}
                      {!refreshPaused && '. Click to pause.'}
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            )}
            <p
              role={phase.kind === 'idle' ? 'alert' : undefined}
              className={cn(
                'flex min-w-0 items-center gap-2',
                phase.kind === 'idle'
                  ? 'text-destructive'
                  : 'text-muted-foreground',
              )}
            >
              {busy && <HourglassSpinner />}
              <span className="line-clamp-2">{status}</span>
            </p>
          </div>
          {refresh && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Refresh"
              disabled={phase.kind !== 'idle' || manualRefreshPending}
              onClick={() => startManualRefresh(() => refresh())}
            >
              <ArrowClockwiseIcon />
            </Button>
          )}
        </div>
      )}
      {approval && (
        <ToolApproval
          tool={approval.tool}
          args={approval.args}
          onApprove={() => approval.answer(true)}
          onDecline={() => approval.answer(false)}
        />
      )}
    </div>
  )
}
