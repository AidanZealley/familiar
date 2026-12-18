import { useQuery } from '@tanstack/react-query'
import { CapabilitySwitch } from '@/components/capability-switch'
import { ConnectionToggles } from '@/components/connection-toggles'
import { connectionsQuery } from '@/components/connections'
import { isComputer } from '@/lib/computers'
import { capabilitiesKey, useFamiliarStore } from '@/lib/familiar'
import { formatTokens } from '@/lib/format'
import { useCapabilitySource } from '../../useCapabilitySource'
import { RemoveComputerDialog } from '../remove-computer-dialog'
import { WebhookToggles } from './components/webhook-toggles'
import type { ToolsSettingsProps } from './types'

/**
 * Each of the workspace's plugins and MCP servers, switched on or off for
 * this Familiar, and what its tools add to every request. Switching its
 * computer off removes it, so that asks first. Then the same for webhooks.
 */
export const ToolsSettings = ({ familiar }: ToolsSettingsProps) => {
  const source = useCapabilitySource(familiar)
  const store = useFamiliarStore()
  const { data: connections } = useQuery(connectionsQuery)
  // Under its capabilities' key, so switching one refreshes it; servers'
  // modes and tool settings change elsewhere, and it's fetched again here.
  const { data: tokens } = useQuery({
    queryKey: [...capabilitiesKey(familiar.id), 'tool-tokens'],
    queryFn: () => store.capabilities.tokens(),
  })

  return (
    <div className="flex flex-col gap-3">
      {tokens !== undefined && (
        <p className="text-sm text-muted-foreground">
          {familiar.name}’s tools add {formatTokens(tokens)} to every request:
          its own, its eager servers’ tools, and a line per server in code mode.
        </p>
      )}
      <ConnectionToggles
        connections={connections}
        toggle={(connection) => (
          <CapabilitySwitch
            connection={connection}
            source={source}
            label={`${familiar.name} uses ${connection.title}`}
            confirmOff={
              isComputer(connection)
                ? (dialog) => (
                    <RemoveComputerDialog familiar={familiar} {...dialog} />
                  )
                : undefined
            }
          />
        )}
      />
      <div className="mt-5">
        <WebhookToggles familiar={familiar} />
      </div>
    </div>
  )
}
