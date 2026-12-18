import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Switch } from '@/components/ui/switch'
import { webhooksQuery } from '@/components/webhooks'
import { workspace } from '@/lib/familiar'
import type { WebhookSwitchProps } from './types'

/** Whether a Familiar uses a webhook. While a change runs, it shows what it sets. */
export const WebhookSwitch = ({ familiar, webhook }: WebhookSwitchProps) => {
  const client = useQueryClient()
  const use = useMutation({
    mutationFn: (on: boolean) =>
      workspace.webhooks.use(familiar.id, webhook.id, on),
    // Returned, so it's pending until the list has the change.
    onSettled: () =>
      client.invalidateQueries({ queryKey: webhooksQuery.queryKey }),
  })

  return (
    <div className="flex flex-col items-end gap-1">
      <Switch
        aria-label={`${familiar.name} uses ${webhook.name}`}
        checked={
          use.isPending
            ? use.variables
            : webhook.familiars.includes(familiar.id)
        }
        disabled={use.isPending}
        onCheckedChange={(on) => use.mutate(on)}
      />
      {use.error && (
        <p role="alert" className="text-xs text-destructive">
          {use.error.message}
        </p>
      )}
    </div>
  )
}
