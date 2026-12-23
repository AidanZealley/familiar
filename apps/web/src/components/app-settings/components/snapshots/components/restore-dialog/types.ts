import type { Snapshot } from '@/lib/snapshots'

export type RestoreDialogProps = {
  snapshot: Snapshot
  /** Whether Familiar is its service, which can stop itself to restore. */
  service: boolean
  open: boolean
  onClose(): void
  onRestore(): void
}
