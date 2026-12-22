import type { DoingProps } from './types'

/** What it's doing, in pixels: dots while it thinks, a level while it replies. */
export const Doing = ({ mood }: DoingProps) =>
  mood !== 'idle' && (
    <span
      role="img"
      aria-label={mood === 'thinking' ? 'Thinking' : 'Replying'}
      className="flex h-5 shrink-0 items-end gap-1"
    >
      {(mood === 'thinking' ? [1, 1, 1] : [2, 4, 3]).map((bar, index) => (
        <span
          key={index}
          className="w-[5px] animate-pulse bg-current motion-reduce:animate-none"
          style={{ height: bar * 5, animationDelay: `${index * 180}ms` }}
        />
      ))}
    </span>
  )
