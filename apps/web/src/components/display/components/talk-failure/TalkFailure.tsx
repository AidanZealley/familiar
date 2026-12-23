import { cn } from 'cn'
import type { TalkFailureProps } from './types'

/**
 * Why Talk couldn't start, for a moment, over the foot of what it's in. Its
 * page's colours are the other way round, so it isn't read as the Familiar's.
 */
export const TalkFailure = ({ talk, className }: TalkFailureProps) =>
  talk?.failure && (
    <p
      role="alert"
      className={cn(
        'absolute inset-x-0 bottom-0 flex items-center bg-(--ink) leading-tight font-medium text-(--paper)',
        className,
      )}
    >
      {talk.failure}
    </p>
  )
