import { cn } from 'cn'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Button } from '@/components/ui/button'
import type { LoadingButtonProps } from './types'

const SMALL_SIZES = ['xs', 'sm', 'icon-xs', 'icon-sm']

/**
 * A Button that shows an hourglass while work is pending. The label stays in
 * place, hidden, so the button never changes size.
 */
export const LoadingButton = ({
  isLoading,
  children,
  disabled,
  className,
  size,
  ...props
}: LoadingButtonProps) => (
  <Button
    className={cn('relative', className)}
    size={size}
    disabled={disabled || isLoading}
    aria-busy={isLoading || undefined}
    {...props}
  >
    <span
      className={cn(
        'inline-flex items-center gap-[inherit]',
        isLoading && 'opacity-0',
      )}
    >
      {children}
    </span>
    {isLoading && (
      <span className="absolute inset-0 flex items-center justify-center">
        <HourglassSpinner
          className={size && SMALL_SIZES.includes(size) ? 'size-2.5' : 'size-3'}
        />
      </span>
    )}
  </Button>
)
