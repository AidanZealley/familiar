import type { FamiliarSummary } from '@familiar-ai/client'
import type { MailboxDetails } from '@familiar-ai/email'

export type MailboxFormProps = {
  familiar: FamiliarSummary
  /** The mailbox it changes, or null for its first. */
  saved: MailboxDetails | null
  onDone: () => void
}
