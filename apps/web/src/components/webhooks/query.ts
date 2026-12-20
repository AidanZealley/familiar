import type { WebhookView } from '@familiar-ai/client'
import { queryOptions } from '@tanstack/react-query'
import { workspace } from '@/lib/familiar'
import { formatAgo } from '@/lib/format'

/**
 * Fetched, not mirrored: messages arrive from other apps, so the list is
 * polled while it's shown.
 */
export const webhooksQuery = queryOptions({
  queryKey: ['webhooks'],
  queryFn: () => workspace.webhooks.list(),
  refetchInterval: 5000,
})

/** A webhook's latest messages: under the list's key, so removing one refreshes both. */
export const messagesQuery = (id: string) =>
  queryOptions({
    queryKey: [...webhooksQuery.queryKey, id],
    queryFn: () => workspace.webhooks.values(id),
    refetchInterval: 5000,
  })

/** When a webhook last had a message, in words. */
export const lastHeard = ({ last }: WebhookView) =>
  last === undefined
    ? 'Waiting for the first message'
    : `Last message ${formatAgo(last)}`
