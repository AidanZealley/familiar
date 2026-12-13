import { useQuery } from '@tanstack/react-query'
import type { SettingsPage } from '@/components/settings-dialog'
import { StatusDot } from '@/components/status-dot'
import { connectionsQuery } from './query'
import { idOf, sortConnections, statusOf } from './status'

/** Each connection's page in Settings › Connections, in its list's order. */
export const useConnectionPages = (): SettingsPage[] =>
  sortConnections(useQuery(connectionsQuery).data ?? []).map((connection) => ({
    id: idOf(connection),
    label: connection.title,
    media: <StatusDot tone={statusOf(connection).tone} />,
  }))
