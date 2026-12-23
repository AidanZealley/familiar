import type { Snapshot } from '@/lib/snapshots'

export type SnapshotRowProps = {
  snapshot: Snapshot
  onRestore(): void
  onDelete(): void
}
