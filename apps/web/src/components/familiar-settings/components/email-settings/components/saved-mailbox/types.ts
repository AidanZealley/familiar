import type { FamiliarSummary } from '@familiar-ai/client'
import type { MailboxDetails } from '@familiar-ai/email'

export type SavedMailboxProps = {
  familiar: FamiliarSummary
  mailbox: MailboxDetails
  onChange: () => void
}
