import { PixelBars } from '../pixel-bars'
import type { DoingProps } from './types'

/** What it's doing, in pixels: hopping while it thinks, a level while it replies. */
export const Doing = ({ mood }: DoingProps) =>
  mood !== 'idle' && (
    <span
      role="img"
      aria-label={mood === 'thinking' ? 'Thinking' : 'Replying'}
      className="shrink-0"
    >
      <PixelBars motion={mood === 'thinking' ? 'hop' : 'level'} count={3} />
    </span>
  )
