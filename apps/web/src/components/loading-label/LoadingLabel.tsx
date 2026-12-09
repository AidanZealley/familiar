import { cn } from 'cn'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import type { LoadingLabelProps } from './types'

/** In-app loading: the hourglass beside a few words on what's loading. */
export const LoadingLabel = ({ label, className }: LoadingLabelProps) => (
  <p
    role="status"
    className={cn(
      'flex items-center gap-2 text-sm text-muted-foreground',
      className,
    )}
  >
    <HourglassSpinner />
    {label}
  </p>
)
