import type { RestoreEffect, Snapshot } from '@/lib/snapshots'

export type RestoreDialogProps = {
  snapshot: Snapshot
  /** Whether Familiar is its service, which can stop itself to restore. */
  service: boolean
  open: boolean
  onClose(): void
  /** Given what the owner was told it would do. */
  onRestore(effect: RestoreEffect): void
}
