import { WebhooksLogoIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { lastHeard, webhooksQuery } from '@/components/webhooks'
import { WebhookSwitch } from './components/webhook-switch'
import type { WebhookTogglesProps } from './types'

/** Each of the workspace's webhooks, switched on or off for this Familiar. */
export const WebhookToggles = ({ familiar }: WebhookTogglesProps) => {
  const { data: webhooks, error } = useQuery(webhooksQuery)

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-medium">Webhooks</h3>
        <p className="text-sm text-muted-foreground">
          What {familiar.name} can watch for and tell you about. Switching one
          off ends {familiar.name}’s monitors on it.
        </p>
      </div>
      {!webhooks ? (
        error ? (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        ) : (
          <span
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <HourglassSpinner />
            Loading webhooks…
          </span>
        )
      ) : webhooks.length ? (
        <ItemGroup className="gap-1.5">
          {webhooks.map((webhook) => (
            <Item
              key={webhook.id}
              variant="outline"
              size="sm"
              className="flex-nowrap items-start"
            >
              <ItemMedia variant="icon">
                <WebhooksLogoIcon />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="text-sm">{webhook.name}</ItemTitle>
                <ItemDescription>{lastHeard(webhook)}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <WebhookSwitch familiar={familiar} webhook={webhook} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <p className="text-xs text-muted-foreground">
          No webhooks yet. Add one in Settings › Webhooks.
        </p>
      )}
    </section>
  )
}
