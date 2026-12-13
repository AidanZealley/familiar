import { HourglassSpinner } from '@/components/hourglass-spinner'
import { cn } from 'cn'
import type { StatusDotProps } from './types'

const colours = {
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  bad: 'bg-destructive',
  // Opaque, so whatever it sits on, such as an icon, never shows through.
  off: 'bg-[color-mix(in_oklab,var(--muted-foreground)_50%,var(--background))]',
}

/** Decorative: the status label beside it says the same in words. */
export const StatusDot = ({ tone, onIcon, className }: StatusDotProps) => (
  <span
    aria-hidden
    className={cn(
      'grid size-4 shrink-0 place-items-center',
      // Opaque too, for the same reason as off.
      onIcon &&
        tone === 'busy' &&
        'bg-[color-mix(in_oklab,var(--foreground)_12%,var(--background))]',
      className,
    )}
  >
    {tone === 'busy' ? (
      <HourglassSpinner
        className={
          onIcon ? 'size-2.5 text-foreground' : 'text-muted-foreground'
        }
      />
    ) : (
      <span className={cn('size-2', colours[tone])} />
    )}
  </span>
)
