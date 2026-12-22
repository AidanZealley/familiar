import { ImapFlow } from 'imapflow'
import type { Mailbox } from './mailbox.ts'

/** How long a whole visit may take, and each step within it. */
const VISIT_MS = 60_000
const CONNECT_MS = 15_000
const SILENCE_MS = 20_000

/** Why a mailbox couldn't be used, in words for the owner or the Familiar. */
export class MailboxError extends Error {}

/**
 * Signs in to `mailbox`, does `work` and disconnects, whatever happens. It
 * stops when `signal` does, or after a minute.
 */
export async function visit<T>(
  mailbox: Mailbox,
  signal: AbortSignal | undefined,
  work: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(VISIT_MS)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  stop.throwIfAborted()
  const client = new ImapFlow({
    host: mailbox.server,
    port: mailbox.port,
    // TLS from the start, with a certificate this machine trusts.
    secure: true,
    tls: { rejectUnauthorized: true },
    auth: { user: mailbox.username, pass: mailbox.password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_MS,
    greetingTimeout: CONNECT_MS,
    socketTimeout: SILENCE_MS,
  })
  // It also reports a lost connection here, which fails what's running too.
  client.on('error', () => {})
  const close = () => client.close()
  stop.addEventListener('abort', close)
  let signedIn = false
  try {
    await client.connect()
    signedIn = true
    return await work(client)
  } catch (error) {
    // Stopped: the run reports that itself.
    signal?.throwIfAborted()
    throw error instanceof MailboxError
      ? error
      : new MailboxError(
          signedIn
            ? `Signed in to ${mailbox.server}, but it couldn't do that.`
            : problem(error, mailbox),
        )
  } finally {
    stop.removeEventListener('abort', close)
    client.close()
  }
}

/** Opens `folder` read-only, so nothing done in it changes the mailbox. */
export const openFolder = (client: ImapFlow, folder: string) =>
  client.mailboxOpen(folder, { readOnly: true })

/** Why it couldn't sign in, never quoting the server, which could repeat anything. */
function problem(error: unknown, { server, port }: Mailbox) {
  const { code = '', authenticationFailed } = error as {
    code?: string
    authenticationFailed?: boolean
  }
  if (authenticationFailed) {
    return `${server} refused the username or password.`
  }
  if (/^(ENOTFOUND|EAI_)/.test(code)) {
    return `There's no server at ${server}.`
  }
  if (/CERT|UNABLE_TO_VERIFY/.test(code)) {
    return `${server}'s certificate isn't trusted, so the password wasn't sent.`
  }
  return `${server} didn't answer as a mail server on port ${port}.`
}
