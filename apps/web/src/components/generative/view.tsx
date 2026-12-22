import { useEffect, type ReactNode } from 'react'
import { toolCalls, type Host, type SourceStatus, type Spec } from 'gencn'
import { useGencnView, type ViewBlocks } from 'gencn/react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const clock = (at: number) => new Date(at).toLocaleTimeString()

/** How current a view is, by its worst source: the words are yours to edit. */
function statusOf(sources: SourceStatus[]) {
  const stale = sources.find((source) => source.kind === 'stale')
  if (stale) {
    return {
      kind: 'lost',
      text: `${stale.problem} Last updated at ${clock(stale.at)}.`,
    }
  }
  const failed = sources.find((source) => source.kind === 'failed')
  if (failed) return { kind: 'lost', text: failed.problem }
  if (!sources.length) return { kind: 'still', text: '' }
  return sources.some((source) => source.kind === 'loading')
    ? { kind: 'loading', text: 'Loading…' }
    : { kind: 'live', text: 'Live' }
}

export type ViewProps = {
  spec: Spec
  /** Your `createBlocks(catalog, [...])`. */
  blocks: ViewBlocks
  host: Host
  /** Takes the line's place while it's there, such as to approve a call. */
  ask?: ReactNode
  className?: string
}

/**
 * A generated view, over one line saying how it's doing. The line keeps its
 * height whatever it says, so nothing around it moves. Edit it, or build
 * your own on `useGencnView`, which gives you the same parts.
 */
export function View({ spec, blocks, host, ask, className }: ViewProps) {
  const { ref, view, sources, actionProblem, problem } = useGencnView(spec, {
    blocks,
    host,
  })
  // Written for whoever made the spec, not the person looking at it.
  useEffect(() => {
    if (problem !== undefined) console.error(problem)
  }, [problem])
  if (problem !== undefined) {
    return (
      <p role="alert" className={cn('text-sm text-destructive', className)}>
        This view can't be shown.
      </p>
    )
  }

  const statuses = Object.values(sources)
  const { kind, text } = statusOf(statuses)
  const line = (
    <>
      {text}
      {actionProblem && (
        <span className="text-destructive">
          {text && ' '}
          {actionProblem}
        </span>
      )}
    </>
  )
  return (
    <div ref={ref} className={cn('flex flex-col gap-2', className)}>
      <div
        className={cn('transition-opacity', kind === 'lost' && 'opacity-50')}
      >
        {view}
      </div>
      {(statuses.length > 0 || toolCalls(spec).length > 0) && (
        <div
          role="status"
          className="flex h-6 items-center gap-1.5 text-xs text-muted-foreground"
        >
          {ask}
          {!ask && text && (
            <span
              aria-hidden
              className={cn(
                'size-1.5 shrink-0 rounded-full bg-muted-foreground',
                kind === 'live' && 'bg-emerald-500',
                kind === 'lost' && 'bg-destructive',
              )}
            />
          )}
          {ask ? null : kind === 'lost' || actionProblem ? (
            // One line, cut short: a tap shows it all, over the page.
            <Popover>
              <PopoverTrigger className="min-w-0 truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {line}
              </PopoverTrigger>
              <PopoverContent align="start" className="text-sm wrap-anywhere">
                {line}
              </PopoverContent>
            </Popover>
          ) : (
            <span className="truncate">{text}</span>
          )}
        </div>
      )}
    </div>
  )
}
