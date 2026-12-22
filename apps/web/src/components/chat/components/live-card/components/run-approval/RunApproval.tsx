import { HandPalmIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { toolName } from '../../../tool-call/label'
import type { RunApprovalProps } from './types'

/**
 * Asks whether to run what a card's control calls, as a reply's approvals
 * do, but on one line: the whole call opens over the page. A phone
 * has no room for the server's name, so it's only there.
 */
export const RunApproval = ({ ask }: RunApprovalProps) => {
  const name = toolName(ask.tool)
  const [server, tool] = name.includes(' · ')
    ? name.split(' · ', 2)
    : [undefined, name]
  // What it's about, such as a lock's name: the args that are a word or number.
  const about = Object.values(ask.args).filter(
    (value) => typeof value === 'string' || typeof value === 'number',
  )
  return (
    <>
      <Popover>
        <PopoverTrigger
          aria-label={`Waiting for you: run ${name}? Show the whole call`}
          className="min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Marker className="text-amber-600 dark:text-amber-400">
            <MarkerIcon>
              <HandPalmIcon />
            </MarkerIcon>
            <MarkerContent className="min-w-0 shimmer truncate">
              {server && <span className="hidden sm:inline">{server} · </span>}
              {[tool, ...about].join(' · ')}
            </MarkerContent>
          </Marker>
        </PopoverTrigger>
        <PopoverContent align="start" className="text-sm wrap-anywhere">
          <p>Run {name}?</p>
          <pre className="max-h-64 overflow-y-auto font-mono text-xs whitespace-pre-wrap text-muted-foreground">
            {JSON.stringify(ask.args, null, 2)}
          </pre>
        </PopoverContent>
      </Popover>
      <Button size="xs" className="ml-1.5" onClick={() => ask.answer(true)}>
        Approve
      </Button>
      <Button size="xs" variant="outline" onClick={() => ask.answer(false)}>
        Decline
      </Button>
    </>
  )
}
