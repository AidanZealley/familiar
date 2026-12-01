import type { AttachedCountProps } from './types'

/** How many images or files a message carries, as an icon, with the number if several. */
export const AttachedCount = ({ icon, count, noun }: AttachedCountProps) => (
  <span
    className="flex shrink-0 items-center gap-0.5"
    aria-label={`${count} ${noun}${count === 1 ? '' : 's'}`}
  >
    {icon}
    {count > 1 && <span className="text-[11px] tabular-nums">{count}</span>}
  </span>
)
