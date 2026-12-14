import { cn } from 'cn'
import { IconTile } from '@/components/icon-tile'
import type { NoticeProps } from './types'

/** Something the owner needs to do, and the button that does it. */
export const Notice = ({
  icon,
  title,
  description,
  action,
  className,
}: NoticeProps) => (
  <section
    className={cn(
      'flex flex-wrap items-center gap-3 border bg-card p-3',
      className,
    )}
  >
    <IconTile icon={icon} />
    <div className="min-w-44 flex-1">
      <h2 className="text-sm font-medium">{title}</h2>
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
    {action}
  </section>
)
