import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { webhooksQuery } from '@/components/webhooks'
import { useFamiliar, workspace } from '@/lib/familiar'
import { affectedMonitors, liveMonitors } from '../../../../affectedMonitors'
import { RemoveMonitorsDialog } from '@/components/remove-monitors-dialog'
import type { WebhookSwitchProps } from './types'

/** Whether a Familiar uses a webhook. While a change runs, it shows what it sets. */
export const WebhookSwitch = ({ familiar, webhook }: WebhookSwitchProps) => {
  const [confirming, setConfirming] = useState(false)
  const monitors = useFamiliar(liveMonitors)
  const count = monitors && affectedMonitors(monitors, { webhook: webhook.id })
  const enabled = webhook.familiars.includes(familiar.id)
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
        checked={use.isPending ? use.variables : enabled}
        disabled={use.isPending || (enabled && !monitors)}
        onCheckedChange={(on) =>
          !on && count ? setConfirming(true) : use.mutate(on)
        }
      />
      {count ? (
        <RemoveMonitorsDialog
          open={confirming}
          onOpenChange={setConfirming}
          onConfirm={() => use.mutate(false)}
          source={webhook.name}
          familiar={familiar.name}
          count={count}
        />
      ) : null}
      {use.error && (
        <p role="alert" className="text-xs text-destructive">
          {use.error.message}
        </p>
      )}
    </div>
  )
}
