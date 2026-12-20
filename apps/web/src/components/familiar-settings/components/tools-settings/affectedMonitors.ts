import type { FamiliarState, Monitor } from '@familiar-ai/client'

// Wait for the Familiar's live list before allowing a destructive toggle.
export const liveMonitors = (state: FamiliarState) =>
  state.connection === 'open' ? state.monitors?.monitors : undefined

// Match core's readsThrough. A button alone doesn't depend on a live source.
export function affectedMonitors(
  monitors: Record<string, Monitor>,
  source: { connection: string } | { webhook: string },
) {
  return Object.values(monitors).filter(({ trigger, signals, picture }) =>
    'webhook' in source
      ? (trigger.kind === 'event' && trigger.on.webhook === source.webhook) ||
        Object.values(signals).some(
          (ref) => 'webhook' in ref && ref.webhook === source.webhook,
        )
      : picture?.tool.startsWith(`mcp__${source.connection}__`) ||
        Object.values(signals).some(
          (ref) => 'resource' in ref && ref.connection === source.connection,
        ),
  ).length
}
