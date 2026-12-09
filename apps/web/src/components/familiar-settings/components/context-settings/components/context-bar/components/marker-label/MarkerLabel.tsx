import type { MarkerLabelProps } from './types'

/** Text under a marker's line, beside it on the side with room. */
export const MarkerLabel = ({ text, row, flip, viewBox }: MarkerLabelProps) => (
  <text
    x={(viewBox?.x ?? 0) + (flip ? -4 : 4)}
    y={(viewBox?.y ?? 0) + (viewBox?.height ?? 0) + 12 + row * 14}
    textAnchor={flip ? 'end' : 'start'}
    className="fill-muted-foreground text-[11px]"
  >
    {text}
  </text>
)
