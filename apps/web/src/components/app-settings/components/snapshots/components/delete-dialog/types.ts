import type { Snapshot } from '@/lib/snapshots'

export type DeleteDialogProps = {
  snapshot: Snapshot
  open: boolean
  onClose(): void
}
