import { lastHeard } from '../../query'
import type { WebhookListProps } from './types'

/** Each webhook, and when it was last heard from. */
export const WebhookList = ({ webhooks, onSelect }: WebhookListProps) =>
  webhooks.length ? (
    <ul aria-label="Webhooks" className="flex flex-col gap-1">
      {webhooks.map((webhook) => (
        <li key={webhook.id}>
          <button
            type="button"
            onClick={() => onSelect(webhook.id)}
            className="flex w-full flex-col px-2 py-2 text-left text-sm hover:bg-muted"
          >
            <span className="w-full truncate font-medium">{webhook.name}</span>
            <span className="text-xs text-muted-foreground">
              {lastHeard(webhook)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  ) : (
    <p className="px-2 py-8 text-center text-sm text-muted-foreground">
      No webhooks yet.
    </p>
  )
