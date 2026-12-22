import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useCapability } from '@/components/capability-switch'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { emailPlugin, mailboxQuery } from '@/lib/email'
import { useCapabilitySource } from '../../useCapabilitySource'
import { MailboxForm } from './components/mailbox-form'
import { SavedMailbox } from './components/saved-mailbox'
import { TurnOnEmail } from './components/turn-on-email'
import type { EmailSettingsProps } from './types'

/**
 * A Familiar's mailbox: the offer to turn email on, then its details, or
 * the form for them. Whether it's on is its `email` capability, the same
 * one the Tools page switches; the details stay saved while it's off.
 */
export const EmailSettings = ({ familiar }: EmailSettingsProps) => {
  const capability = useCapability(useCapabilitySource(familiar), emailPlugin)
  const { data: mailbox, error } = useQuery(mailboxQuery(familiar.id))
  const [changing, setChanging] = useState(false)

  if (capability.on === false) {
    return (
      <TurnOnEmail
        familiar={familiar}
        busy={capability.busy}
        error={capability.error?.message}
        onTurnOn={() => capability.set(true)}
      />
    )
  }
  if (capability.on === undefined || mailbox === undefined) {
    const problem = capability.error ?? error
    return problem ? (
      <p role="alert" className="text-sm text-destructive">
        {problem.message}
      </p>
    ) : (
      <span
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <HourglassSpinner />
        Loading {familiar.name}'s mailbox…
      </span>
    )
  }
  return mailbox && !changing ? (
    <SavedMailbox
      familiar={familiar}
      mailbox={mailbox}
      onChange={() => setChanging(true)}
    />
  ) : (
    <MailboxForm
      familiar={familiar}
      saved={mailbox}
      onDone={() => setChanging(false)}
    />
  )
}
