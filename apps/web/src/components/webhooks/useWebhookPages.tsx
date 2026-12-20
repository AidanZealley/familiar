import { useQuery } from '@tanstack/react-query'
import type { SettingsPage } from '@/components/settings-dialog'
import { webhooksQuery } from './query'

/** Read the list fetched by Webhooks without polling on other settings pages. */
export const useWebhookPages = (): SettingsPage[] =>
  (useQuery({ ...webhooksQuery, enabled: false }).data ?? []).map(
    ({ id, name }) => ({
      id,
      label: name,
    }),
  )
