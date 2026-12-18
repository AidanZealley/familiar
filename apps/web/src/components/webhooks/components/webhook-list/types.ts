import type { WebhookView } from '@familiar-ai/client'

export type WebhookListProps = {
  webhooks: WebhookView[]
  onSelect(id: string): void
}
