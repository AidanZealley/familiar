import type { ConfirmDialogProps } from '@/components/capability-switch'

export type RemoveMonitorsDialogProps = ConfirmDialogProps & {
  source: string
  familiar?: string
  count: number
}
