import { HammerIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import type { JobMarkerProps } from './types'

/** That a background job is under way in a conversation, and whether it needs the person. */
export const JobMarker = ({ jobs }: JobMarkerProps) => {
  if (!jobs.length) {
    return null
  }
  const asking = jobs.some(({ status }) => status === 'asking')
  const label = asking ? 'A background job needs you' : 'Doing a background job'
  return (
    <span
      title={label}
      className={cn(
        'ml-auto shrink-0',
        asking ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground',
      )}
    >
      <HammerIcon className={cn('size-3', !asking && 'animate-pulse')} />
      <span className="sr-only">{label}</span>
    </span>
  )
}
