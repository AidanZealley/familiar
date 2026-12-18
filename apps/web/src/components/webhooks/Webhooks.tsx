import { useQuery } from '@tanstack/react-query'
import { PlusIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Problem } from '@/components/problem'
import { SettingsDrawer } from '@/components/settings-drawer'
import { Button } from '@/components/ui/button'
import { useDialogPage, useDialogs } from '@/lib/dialogs'
import { AddWebhookForm } from './components/add-webhook-form'
import { WebhookDetail } from './components/webhook-detail'
import { WebhookList } from './components/webhook-list'
import { webhooksQuery } from './query'

/**
 * Settings › Webhooks: the list, or the webhook the dialog's page names. A
 * removed one is no longer found, so the list shows again.
 */
export const Webhooks = () => {
  const { data: webhooks, error, refetch } = useQuery(webhooksQuery)
  const id = useDialogPage()
  const { showCategory } = useDialogs()
  const show = (id: string) => void showCategory('webhooks', id)
  const [adding, setAdding] = useState(false)

  if (!webhooks) {
    return error ? (
      <Problem
        title="Couldn't load webhooks"
        description={error.message}
        action={
          <Button variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        }
      />
    ) : (
      <span
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <HourglassSpinner />
        Loading webhooks…
      </span>
    )
  }

  const selected = webhooks.find((webhook) => webhook.id === id)
  if (selected) {
    return <WebhookDetail key={selected.id} webhook={selected} />
  }
  return (
    <div className="flex flex-col gap-4">
      <Button
        variant="outline"
        className="self-start"
        onClick={() => setAdding(true)}
      >
        <PlusIcon />
        Add webhook
      </Button>
      <WebhookList webhooks={webhooks} onSelect={show} />
      <SettingsDrawer
        open={adding}
        onClose={() => setAdding(false)}
        title="Add a webhook"
        description="You get a URL to paste into the app. Then switch it on for each Familiar that should use it, in its Tools."
      >
        <AddWebhookForm
          onAdded={(id) => {
            setAdding(false)
            show(id)
          }}
        />
      </SettingsDrawer>
    </div>
  )
}
