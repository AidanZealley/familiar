import { cn } from 'cn'
import type { PixelBarsProps } from './types'

/**
 * A row of pixels at work, in whole steps: squares that hop in turn, or bars
 * that rise and fall. Only for show, as a display hears nothing itself.
 */
export const PixelBars = ({ motion, count }: PixelBarsProps) => (
  <span aria-hidden className="flex h-6 items-end gap-1">
    {Array.from({ length: count }, (_, index) => (
      <span
        key={index}
        className={cn(
          'w-1.5 bg-current motion-reduce:animate-none',
          motion === 'hop'
            ? 'h-1.5 animate-pixel-hop'
            : 'h-full origin-bottom scale-y-50 animate-pixel-level',
        )}
        style={{
          animationDelay: `${motion === 'hop' ? index * 200 : index * -390}ms`,
        }}
      />
    ))}
  </span>
)
