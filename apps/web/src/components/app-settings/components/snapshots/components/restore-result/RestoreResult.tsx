import { cn } from 'cn'
import { formatAgo } from '@/lib/format'
import { useNow } from '@/lib/now'
import { formatMade } from '@/lib/snapshots'
import type { RestoreResultProps } from './types'

const DAY = 24 * 60 * 60 * 1000

/** How the last restore ended, for a day after. */
export const RestoreResult = ({ restore }: RestoreResultProps) => {
  const now = useNow(60_000)
  const { phase, made, error } = restore
  const ended = Date.parse(restore.endedAt ?? restore.startedAt)
  if (now - ended > DAY) {
    return null
  }
  return (
    <div className="flex flex-col gap-1 border p-3">
      <span className="text-xs text-muted-foreground">
        Last restore, {formatAgo(ended)}
      </span>
      <span
        className={cn(
          'text-sm wrap-anywhere',
          phase !== 'done' && 'text-destructive',
        )}
      >
        {phase === 'done'
          ? `Familiar went back to ${made ? formatMade(made) : 'a snapshot'}. To undo it, restore the snapshot from before the restore.`
          : phase === 'interrupted'
            ? 'The restore stopped part way. Check that Familiar is how you expect, and restore again if not.'
            : `The restore failed: ${error}`}
      </span>
    </div>
  )
}
