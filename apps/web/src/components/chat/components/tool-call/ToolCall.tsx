import { WrenchIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { useFamiliars } from '@/lib/workspace'
import { useComputerControl, useHandBack } from '@/lib/computer-control'
import { partNames } from '@/lib/computers'
import { Activity } from '../activity'
import { ForwardedTo } from './components/forwarded-to'
import { NestedCalls } from './components/nested-calls'
import { forwardedTo } from './forwarded'
import { toolLabel } from './label'
import type { ToolCallProps } from './types'

export const ToolCall = ({ call, familiar }: ToolCallProps) => {
  const id = useFamiliars().find((item) => item.id === familiar)?.id
  const { details } = call
  const waiting =
    call.status === 'running' &&
    typeof details === 'object' &&
    details !== null &&
    'waiting' in details &&
    details.waiting === true
  const part =
    waiting && 'part' in details && details.part === 'browser'
      ? 'browser'
      : 'desktop'
  const held = useComputerControl(id, part) === 'held'
  const handBack = useHandBack()
  const forwarded = forwardedTo(call)
  // A script reads as itself, not as JSON with its newlines escaped.
  const script =
    call.name === 'codemode' && typeof call.arguments.code === 'string'
      ? call.arguments.code
      : undefined
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2">
        <Activity
          icon={<WrenchIcon />}
          label={
            waiting
              ? held
                ? `Waiting for you to hand back the ${part}`
                : `${partNames[part]} in use on another device`
              : toolLabel(call.name, call.status)
          }
          active={call.status === 'running'}
          failed={call.status === 'error'}
        >
          <pre className="whitespace-pre-wrap text-muted-foreground">
            {script ?? JSON.stringify(call.arguments, null, 2)}
          </pre>
          {call.output && (
            <pre className="max-h-64 overflow-y-auto border-t pt-2 whitespace-pre-wrap">
              {call.output}
            </pre>
          )}
        </Activity>
        {waiting && held && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => id !== undefined && void handBack(id, part)}
          >
            Hand back
          </Button>
        )}
      </div>
      {forwarded && <ForwardedTo to={forwarded} />}
      {call.calls && <NestedCalls calls={call.calls} />}
    </div>
  )
}
