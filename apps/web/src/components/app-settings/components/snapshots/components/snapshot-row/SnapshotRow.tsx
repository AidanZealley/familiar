import {
  ArrowCounterClockwiseIcon,
  DotsThreeIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatBytes } from '@/lib/format'
import { reasonOf, titleOf } from '@/lib/snapshots'
import type { SnapshotRowProps } from './types'

/** One snapshot: when and why it was made, its size, and its actions. */
export const SnapshotRow = ({
  snapshot,
  onRestore,
  onDelete,
}: SnapshotRowProps) => (
  <li className="flex items-center gap-3 py-2">
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm">{titleOf(snapshot)}</span>
      <span className="text-xs text-muted-foreground">
        {snapshot.problem ? (
          <span className="text-destructive">Can't be read</span>
        ) : (
          reasonOf(snapshot)
        )}
        {' · '}
        {formatBytes(snapshot.size)}
      </span>
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={`Actions for ${titleOf(snapshot)}`}
          />
        }
      >
        <DotsThreeIcon weight="bold" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!!snapshot.problem} onClick={onRestore}>
          <ArrowCounterClockwiseIcon />
          Restore
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <TrashIcon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>
)
