import { useMutation } from '@tanstack/react-query'
import {
  ArrowClockwiseIcon,
  BroadcastIcon,
  KeyIcon,
  PencilSimpleIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { RemoveMonitorsDialog } from '@/components/remove-monitors-dialog'
import { Switch } from '@/components/ui/switch'
import { StatusDot } from '@/components/status-dot'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import { workspace } from '@/lib/familiar'
import { cn } from 'cn'
import { statusOf } from '../../status'
import { TransportDetails } from '../transport-details'
import { RemoveServer } from './components/remove-server'
import { ToolList } from './components/tool-list'
import { ToolMode } from './components/tool-mode'
import type { ConnectionDetailProps } from './types'

export const ConnectionDetail = ({
  connection,
  onEdit,
}: ConnectionDetailProps) => {
  const status = statusOf(connection)
  const reconnect = useMutation({
    mutationKey: ['connections'],
    mutationFn: () => workspace.mcp.reconnect(connection.name),
  })

  const liveUpdates = useMutation({
    mutationKey: ['connections'],
    mutationFn: ({
      enabled,
      confirmed,
    }: {
      enabled: boolean
      confirmed?: number
    }) =>
      workspace.mcp.setListenForUpdates(connection.name, enabled, confirmed),
  })

  return (
    <section
      aria-label={connection.title}
      className="flex min-w-0 flex-col gap-6"
    >
      <header className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {connection.kind === 'plugin'
            ? 'Plugin'
            : connection.transport.type === 'http'
              ? 'MCP server over HTTP'
              : 'MCP server run as a local command'}
        </p>
        <div className="flex flex-wrap gap-2">
          {connection.kind === 'plugin' && connection.secrets.length > 0 && (
            <Button variant="outline" onClick={onEdit}>
              <KeyIcon />
              Edit keys
            </Button>
          )}
          {connection.kind === 'mcp' && (
            <>
              <Button variant="outline" onClick={onEdit}>
                <PencilSimpleIcon />
                Edit
              </Button>
              <LoadingButton
                variant="outline"
                isLoading={reconnect.isPending}
                disabled={connection.status.type === 'connecting'}
                onClick={() => reconnect.mutate()}
              >
                <ArrowClockwiseIcon
                  className={cn(
                    connection.status.type === 'connecting' && 'animate-spin',
                  )}
                />
                Reconnect
              </LoadingButton>
              <RemoveServer connection={connection} />
            </>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-2" aria-live="polite">
        <p className="flex items-center gap-2 text-sm font-medium">
          <StatusDot tone={status.tone} />
          {status.label}
        </p>
        {connection.kind === 'mcp' && connection.status.type === 'failed' && (
          <p className="bg-destructive/10 px-3 py-2 font-mono text-xs break-words text-destructive">
            {connection.status.error}
          </p>
        )}
        {status.advice && (
          <p className="text-sm text-muted-foreground">{status.advice}</p>
        )}
        {reconnect.error && (
          <p role="alert" className="text-sm text-destructive">
            {reconnect.error.message}
          </p>
        )}
      </div>

      {connection.kind === 'mcp' && connection.pushesUpdates && (
        <p className="flex items-center gap-2 border bg-card px-3 py-2 text-sm">
          <BroadcastIcon className="size-4 shrink-0" />
          Provides push updates, so Familiars can watch it with monitors.
        </p>
      )}

      {connection.secrets.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Credentials</h3>
          <ul className="flex flex-col gap-3">
            {connection.secrets.map((secret) => (
              <li key={secret.name} className="flex flex-col gap-1 text-sm">
                <span className="flex items-center gap-2">
                  {secret.label}
                  <Badge variant={secret.set ? 'secondary' : 'outline'}>
                    {secret.set ? 'Set' : 'Not set'}
                  </Badge>
                </span>
                <span className="text-xs text-muted-foreground">
                  Sent only to{' '}
                  <span className="font-mono">{secret.origin}</span>. Never
                  shown again once saved.
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {connection.kind === 'mcp' && (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Server</h3>
          <TransportDetails transport={connection.transport} />
        </section>
      )}
      {connection.kind === 'mcp' && <ToolMode connection={connection} />}
      {connection.kind === 'mcp' && connection.transport.type === 'http' && (
        <section className="flex flex-col gap-3">
          <label className="flex items-start justify-between gap-4">
            <span className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Listen for live updates</span>
              <span className="text-xs text-muted-foreground">
                Allow background connections for monitors and tool changes. This
                may increase costs on the connected service.
              </span>
            </span>
            <Switch
              checked={connection.transport.listenForUpdates !== false}
              disabled={liveUpdates.isPending}
              onCheckedChange={(enabled) => liveUpdates.mutate({ enabled })}
            />
          </label>
          {!!liveUpdates.data && (
            <RemoveMonitorsDialog
              source={connection.title}
              count={liveUpdates.data}
              open
              onOpenChange={(open) => {
                if (!open) {
                  liveUpdates.reset()
                }
              }}
              onConfirm={() =>
                liveUpdates.mutate({
                  enabled: false,
                  confirmed: liveUpdates.data,
                })
              }
            />
          )}
          {liveUpdates.error && (
            <p role="alert" className="text-sm text-destructive">
              {liveUpdates.error.message}
            </p>
          )}
        </section>
      )}
      <ToolList connection={connection} />
    </section>
  )
}
