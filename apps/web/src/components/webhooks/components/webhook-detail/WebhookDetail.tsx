import { CopyText } from '@/components/copy-text'
import { useFamiliars } from '@/lib/workspace'
import { lastHeard } from '../../query'
import { LatestMessages } from './components/latest-messages'
import { RemoveWebhook } from './components/remove-webhook'
import type { WebhookDetailProps } from './types'

const example = (url: string) => `curl ${url} \\
  -H 'Content-Type: application/json' \\
  -d '{"state":"finished"}'`

/** One webhook: its URL, how to try it, what it last said and who uses it. */
export const WebhookDetail = ({ webhook }: WebhookDetailProps) => {
  const users = useFamiliars().filter(({ id }) =>
    webhook.familiars.includes(id),
  )
  const { origin, hostname } = window.location
  const url = `${origin}/api/webhooks/${webhook.token}`
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)

  return (
    <section
      aria-label={webhook.name}
      className="flex min-w-0 flex-col gap-6 text-sm"
    >
      <header className="flex flex-col items-start gap-3">
        <p className="text-xs text-muted-foreground">{lastHeard(webhook)}</p>
        <RemoveWebhook webhook={webhook} />
      </header>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">URL</h3>
        <CopyText text={url} label="URL" />
        {local && (
          <p role="note" className="text-destructive">
            Only this computer can reach this address. Open Familiar at its
            network address to get a URL other devices can use.
          </p>
        )}
        <p className="text-muted-foreground">
          Paste it into the app. Anyone who has it can send messages, so keep it
          private. A service on the internet, such as GitHub, needs an address
          it can reach.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">Try it</h3>
        <CopyText text={example(url)} label="command" />
      </section>

      <LatestMessages webhook={webhook.id} />

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">Used by</h3>
        <p className="text-muted-foreground">
          {users.length
            ? `${users.map(({ name }) => name).join(', ')}.`
            : 'No Familiar yet.'}{' '}
          Switch it on or off in each Familiar's Tools.
        </p>
      </section>
    </section>
  )
}
