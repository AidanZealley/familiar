import { cn } from 'cn'
import type { PageKeyProps } from './types'

/** A button big enough to hit from an arm's length, in its page's ink. */
export const PageKey = ({
  label,
  onClick,
  disabled,
  className,
  children,
}: PageKeyProps) => (
  <button
    aria-label={label}
    onClick={onClick}
    disabled={disabled}
    className={cn(
      'grid h-[72px] place-items-center text-[30px] outline-none focus-visible:ring-4 focus-visible:ring-ring focus-visible:ring-inset active:opacity-60 disabled:opacity-40',
      className,
    )}
  >
    {children}
  </button>
)
