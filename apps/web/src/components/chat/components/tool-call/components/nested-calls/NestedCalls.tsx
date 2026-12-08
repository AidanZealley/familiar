import type { NestedCall } from '@familiar-ai/client'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { cn } from 'cn'
import { toolName } from '../../label'
import type { NestedCallsProps } from './types'

const labelOf = ({ name, status }: NestedCall) => {
  const shown = toolName(name)
  return {
    running: `Running ${shown}…`,
    done: `Used ${shown}`,
    error: `${shown} failed`,
    cancelled: `${shown} cancelled`,
  }[status]
}

/** The calls a tool made while it ran, such as a script's, each on its line. */
export const NestedCalls = ({ calls }: NestedCallsProps) => (
  <ol className="ml-6 flex flex-col gap-1 border-l pl-3">
    {calls.map((call) => (
      <li key={call.id} className="flex flex-col">
        <Marker
          className={cn('w-fit', call.status === 'error' && 'text-destructive')}
        >
          <MarkerContent className={cn(call.status === 'running' && 'shimmer')}>
            {labelOf(call)}
          </MarkerContent>
        </Marker>
        {call.error && (
          <p className="font-mono text-xs break-words text-destructive">
            {call.error}
          </p>
        )}
      </li>
    ))}
  </ol>
)
