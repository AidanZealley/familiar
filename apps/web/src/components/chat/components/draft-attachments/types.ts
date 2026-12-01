import type { Attachment } from '@/lib/outbox'

export type DraftAttachmentsProps = {
  attachments: readonly Attachment[]
  /** Offers to try a failed upload again. */
  onRetry?: (attachment: Attachment) => void
  /** Offers a × on each, to remove it. */
  onRemove?: (id: number) => void
  className?: string
}
