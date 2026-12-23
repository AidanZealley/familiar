import { cn } from 'cn'
import { Doing } from '../doing'
import type { NameLineProps } from './types'

/** Who's on the display, and what it's doing. */
export const NameLine = ({ name, mood, note, className }: NameLineProps) => (
  <header
    className={cn(
      'flex h-7 shrink-0 items-center justify-between gap-2 text-[24px] font-medium',
      className,
    )}
  >
    <h1 className="min-w-0 truncate leading-tight">{name}</h1>
    {note ? (
      <p role="alert" className="shrink-0 text-[20px]">
        {note}
      </p>
    ) : (
      <Doing mood={mood} />
    )}
  </header>
)
