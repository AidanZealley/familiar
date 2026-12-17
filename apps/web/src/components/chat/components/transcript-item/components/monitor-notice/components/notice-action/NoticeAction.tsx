import type { ToolRun } from '@familiar-ai/client'
import { useRoomStore } from '@familiar-ai/client/react'
import { CheckIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import { toolName } from '../../../../../tool-call/label'
import type { NoticeActionProps } from './types'

/**
 * One of a notice's buttons. A destructive tool, or one that asks to be
 * approved, takes a second tap, showing the call it will make so that tap
 * approves what the person saw; a tap anywhere else disarms it. It reads as
 * done once the log, or the run's own answer, says it worked, and says why
 * not otherwise, ready to try again.
 */
export const NoticeAction = ({
  familiar,
  action,
  from,
  variant,
  run,
}: NoticeActionProps) => {
  const room = useRoomStore()
  // Where this tap stands: waiting for a second one, under way, or answered.
  const [tap, setTap] = useState<'idle' | 'armed' | 'running' | ToolRun>('idle')
  const button = useRef<HTMLButtonElement>(null)
  const armed = tap === 'armed'

  useEffect(() => {
    if (!armed) {
      return
    }
    const disarm = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !button.current?.contains(event.target as Node)
      ) {
        setTap('idle')
      }
    }
    document.addEventListener('pointerdown', disarm, true)
    document.addEventListener('keydown', disarm, true)
    return () => {
      document.removeEventListener('pointerdown', disarm, true)
      document.removeEventListener('keydown', disarm, true)
    }
  }, [armed])

  const press = async () => {
    if (action.destructive && !armed) {
      setTap('armed')
      return
    }
    setTap('running')
    try {
      const answer = await room.tools.run(familiar, {
        tool: action.tool,
        args: action.args,
        ...(armed && { approved: true }),
        from,
      })
      setTap(answer.outcome === 'ask' ? 'armed' : answer)
    } catch (error) {
      setTap({
        outcome: 'failed',
        ...(error instanceof Error && { message: error.message }),
      })
    }
  }

  const answer = typeof tap === 'object' ? tap : undefined
  if (run?.outcome === 'done' || answer?.outcome === 'done') {
    return (
      <Button variant="outline" disabled>
        <CheckIcon />
        {action.done ?? action.label}
      </Button>
    )
  }
  const failure = answer ?? (tap === 'idle' ? run : undefined)

  return (
    <>
      <LoadingButton
        ref={button}
        isLoading={tap === 'running'}
        variant={armed ? 'destructive' : variant}
        onClick={() => void press()}
      >
        {armed ? `Tap again to ${action.label.toLowerCase()}` : action.label}
      </LoadingButton>
      {armed && (
        <div className="order-last flex w-full flex-col gap-1 border-l pl-3 text-xs wrap-anywhere text-muted-foreground">
          <p>{toolName(action.tool)}</p>
          <pre className="font-mono whitespace-pre-wrap">
            {JSON.stringify(action.args, null, 2)}
          </pre>
        </div>
      )}
      {failure && (
        <p role="alert" className="order-last w-full text-destructive">
          {action.label}: {whyNot(failure)}
        </p>
      )}
    </>
  )
}

/** Why a run didn't come out `done`, in words. */
const whyNot = (run: ToolRun | NonNullable<NoticeActionProps['run']>) => {
  switch (run.outcome) {
    case 'unavailable':
      return 'not available now.'
    case 'running':
      return 'still running.'
    case 'unknown':
      return 'it may not have finished.'
    default:
      return ('message' in run && run.message) || 'it didn’t work.'
  }
}
