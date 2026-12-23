import type { ConnectionInfo, FamiliarSummary } from '@familiar-ai/client'
import type { MailboxDetails } from '@familiar-ai/email'
import { queryOptions } from '@tanstack/react-query'
import { check } from './http'

/** The email plugin, which a Familiar's `email` capability turns on. */
export const emailPlugin = { kind: 'plugin', name: 'email' } as const

/** Whether a connection is the email plugin. */
export const isEmail = ({
  kind,
  name,
}: Pick<ConnectionInfo, 'kind' | 'name'>) =>
  kind === emailPlugin.kind && name === emailPlugin.name

const mailboxPath = (familiar: FamiliarSummary['id']) =>
  `/api/plugins/email/familiars/${familiar}/mailbox`

/** A Familiar's mailbox without its password, or null when it has none. */
export const mailboxQuery = (familiar: FamiliarSummary['id']) =>
  queryOptions({
    queryKey: ['mailbox', familiar],
    queryFn: async () => {
      const response = await fetch(mailboxPath(familiar))
      await check(response)
      return (await response.json()) as MailboxDetails | null
    },
  })

/**
 * Tries the mailbox, then saves it. Without a password it keeps the saved
 * one, which works only for the same server, port and username.
 */
export const saveMailbox = async (
  familiar: FamiliarSummary['id'],
  mailbox: MailboxDetails & { password?: string },
) =>
  check(
    await fetch(mailboxPath(familiar), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mailbox),
    }),
  )

export const forgetMailbox = async (familiar: FamiliarSummary['id']) =>
  check(await fetch(mailboxPath(familiar), { method: 'DELETE' }))
