import type { StatTileProps } from './types'

/** A figure with its label above and what's behind it below. */
export const StatTile = ({ label, value, children }: StatTileProps) => (
  <div className="flex min-w-0 flex-col gap-1 bg-background p-3">
    <span className="text-xs text-muted-foreground">{label}</span>
    <span className="font-sans text-2xl leading-tight font-medium tracking-tight">
      {value}
    </span>
    <div className="flex flex-col text-xs text-muted-foreground">
      {children}
    </div>
  </div>
)
