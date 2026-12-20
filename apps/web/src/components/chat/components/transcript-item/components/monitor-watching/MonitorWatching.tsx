import { EyeIcon } from '@phosphor-icons/react'
import { useMutation } from '@tanstack/react-query'
import { FamiliarLink } from '@/components/familiar-link'
import { Button } from '@/components/ui/button'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { workspace } from '@/lib/familiar'
import { useMonitor } from '@/lib/monitors'
import type { MonitorWatchingProps } from './types'

/**
 * One quiet line saying a Familiar set up a monitor nobody asked for, with
 * a way to stop it while it exists. Once it's gone, it says it was.
 */
export const MonitorWatching = ({
  watching: { familiar, monitor: id, about },
  className,
}: MonitorWatchingProps) => {
  const monitor = useMonitor(familiar, id)
  const stop = useMutation({
    mutationFn: () => workspace.monitors.remove(familiar, id),
  })

  return (
    <div className={className}>
      <Marker>
        <MarkerIcon>
          <EyeIcon />
        </MarkerIcon>
        <MarkerContent>
          <FamiliarLink id={familiar} /> {monitor === null ? 'was' : 'is'}{' '}
          keeping an eye on {about}
        </MarkerContent>
        {monitor && (
          <Button
            variant="link"
            size="xs"
            className="-my-1 h-auto px-0"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            Stop
          </Button>
        )}
      </Marker>
      {monitor && stop.error && (
        <p role="alert" className="text-xs text-destructive">
          {stop.error.message}
        </p>
      )}
    </div>
  )
}
