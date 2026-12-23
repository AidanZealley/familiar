import { useRoomStore } from '@familiar-ai/client/react'
import { HammerIcon, SquareIcon } from '@phosphor-icons/react'
import { useMutation } from '@tanstack/react-query'
import { cn } from 'cn'
import { FamiliarLink } from '@/components/familiar-link'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import { useNow } from '@/lib/now'
import { Question } from '../../../question'
import { toolLabel } from '../../../tool-call/label'
import type { RunningJobProps } from './types'

/**
 * A background job: what it is, how long it has run and what it's doing,
 * with a way to stop it and anything it needs the person to answer.
 */
export const RunningJob = ({ job, dm }: RunningJobProps) => {
  const store = useRoomStore()
  const minutes = Math.floor((useNow(10_000) - job.startedAt) / 60_000)
  const stop = useMutation({ mutationFn: () => store.stopJob(job.id) })
  const asking = job.status === 'asking'

  return (
    <div className="flex flex-col gap-2 border bg-background/80 px-3 py-2 text-xs backdrop-blur-xl">
      <div className="flex items-center gap-2">
        <HammerIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <p className="flex min-w-0 flex-1 items-baseline gap-1.5">
          {!dm && <FamiliarLink id={job.familiar} className="shrink-0" />}
          <span className={cn('truncate font-medium', !asking && 'shimmer')}>
            {job.title}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {minutes < 1 ? 'just started' : `${minutes} min`}
          </span>
          {!asking && job.doing && (
            <span className="min-w-0 truncate text-muted-foreground max-sm:hidden">
              {toolLabel(job.doing, 'running')}
            </span>
          )}
        </p>
        <Button
          variant="ghost"
          size="xs"
          className="-my-1 -mr-1.5"
          aria-label={`Stop ${job.title}`}
          disabled={stop.isPending}
          onClick={() => stop.mutate()}
        >
          {stop.isPending ? <HourglassSpinner /> : <SquareIcon />}
          Stop
        </Button>
      </div>
      {job.questions && (
        <div className="flex max-h-64 flex-col gap-3 overflow-y-auto">
          {job.questions.map((question) => (
            <Question key={question.id} question={question} />
          ))}
        </div>
      )}
      {stop.error && (
        <p role="alert" className="text-destructive">
          {stop.error.message}
        </p>
      )}
    </div>
  )
}
