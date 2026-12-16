import { HandTapIcon } from '@phosphor-icons/react'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { FamiliarLink } from '@/components/familiar-link'
import { toolName } from '../../../tool-call/label'
import type { ToolRunProps } from './types'

/** A tool a person ran for a Familiar, such as from a notice's button. */
export const ToolRun = ({ run }: ToolRunProps) => (
  <div className="flex min-w-0 flex-col gap-1 text-xs">
    <Marker>
      <MarkerIcon>
        <HandTapIcon />
      </MarkerIcon>
      <MarkerContent>
        {run.author.name} ran <FamiliarLink id={run.familiar} />
        ’s {toolName(run.tool)}
        {run.outcome === 'failed' && ' · it failed'}
        {run.outcome === 'unknown' && ' · it may not have finished'}
      </MarkerContent>
    </Marker>
    <p className="ml-5.5 truncate border-l-2 pl-2.5 text-muted-foreground">
      {JSON.stringify(run.args)}
    </p>
  </div>
)
