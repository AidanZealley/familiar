import { useQuery } from '@tanstack/react-query'
import type { SettingsPage } from '@/components/settings-dialog'
import { webhooksQuery } from './query'

/** Each webhook's page in Settings › Webhooks, in its list's order. */
export const useWebhookPages = (): SettingsPage[] =>
  (useQuery(webhooksQuery).data ?? []).map(({ id, name }) => ({
    id,
    label: name,
  }))
