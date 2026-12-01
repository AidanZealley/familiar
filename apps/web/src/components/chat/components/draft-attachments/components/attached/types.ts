import type { Attachment } from '@/lib/outbox'

export type AttachedProps = {
  attachment: Attachment
  /** Its place among the draft's attachments, from 0. */
  index: number
  /** Offers to try its upload again, once it has failed. */
  onRetry?: () => void
  onRemove?: () => void
}
