import { useMutation } from '@tanstack/react-query'
import { BellIcon, EyeIcon, WifiSlashIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import type { Proactivity } from '@familiar-ai/client'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { workspace } from '@/lib/familiar'
import { formatTime } from '@/lib/format'
import { useMonitor } from '@/lib/monitors'
import { MessageImages } from '../../../message-images'
import { NoticeAction } from './components/notice-action'
import { NoticeAfter } from './components/notice-after'
import { NoticeMenu } from './components/notice-menu'
import type { MonitorNoticeProps, NoticeAfter as After } from './types'
import { valuesLine } from './values'

/**
 * A monitor's notice as a card, under a marker saying what it is: `Watching`
 * for a new monitor's announcement, `No data` when its source went silent,
 * else `Noticed`. The notice never changes; its buttons show how their runs
 * came out, and while the monitor exists (live, from its Familiar's
 * stream) its menu steps it down a level, with undo, and at quiet asks
 * whether to stop watching.
 */
export const MonitorNotice = ({ notice }: MonitorNoticeProps) => {
  const announcement = notice.occurrence === undefined && !notice.silent
  const monitor = useMonitor(notice.familiar, notice.monitor)
  const [after, setAfter] = useState<After>()
  const { familiar, monitor: id } = notice
  const less = useMutation({
    mutationFn: () => workspace.monitors.seeLess(familiar, id),
    onSuccess: (stepped) =>
      setAfter(
        stepped.outcome === 'quieter'
          ? { kind: 'quieter', was: stepped.was, now: stepped.now }
          : { kind: 'asking' },
      ),
  })
  const undo = useMutation({
    mutationFn: (was: Proactivity) =>
      workspace.monitors.setProactivity(familiar, id, was),
    onSuccess: () => setAfter(undefined),
  })
  const stop = useMutation({
    mutationFn: () => workspace.monitors.remove(familiar, id),
    onSuccess: () => setAfter({ kind: 'stopped' }),
  })
  const error = less.error ?? undo.error ?? stop.error
  const asking = after?.kind === 'asking'
  const stopped = after?.kind === 'stopped'
  const values = valuesLine(notice.values)

  const seeLess = () => {
    // Quiet is the bottom: only the person stops it.
    if (monitor?.proactivity === 'quiet') {
      setAfter({ kind: 'asking' })
    } else {
      less.mutate()
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Marker>
        <MarkerIcon>
          {announcement ? (
            <EyeIcon />
          ) : notice.silent ? (
            <WifiSlashIcon />
          ) : (
            <BellIcon />
          )}
        </MarkerIcon>
        <MarkerContent>
          {announcement ? 'Watching' : notice.silent ? 'No data' : 'Noticed'}
        </MarkerContent>
      </Marker>
      <Card
        role="group"
        aria-label={`Notice: ${notice.title}`}
        className="m-px max-w-md"
      >
        <CardHeader>
          <CardTitle className="min-w-0 wrap-anywhere">
            {notice.title}
          </CardTitle>
          {monitor && !asking && !stopped && (
            <CardAction>
              <NoticeMenu
                title={notice.title}
                announcement={announcement}
                onSeeLess={seeLess}
                onStop={() => stop.mutate()}
              />
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">
            {notice.silent
              ? `Nothing from its source since ${formatTime(notice.silent)}.`
              : notice.text}
          </p>
          {values && (
            <p className="truncate text-muted-foreground tabular-nums">
              {values}
            </p>
          )}
          {notice.picture && <MessageImages images={[notice.picture]} />}
          {notice.actions.length > 0 && (
            // Hidden, not removed, so a run under way keeps its hourglass.
            <div className="flex flex-wrap gap-2" hidden={asking || stopped}>
              {notice.actions.map((action, index) => (
                <NoticeAction
                  key={index}
                  familiar={notice.familiar}
                  action={action}
                  from={{ notice: notice.entry, action: index }}
                  variant={index === 0 ? 'default' : 'outline'}
                  run={notice.runs[index]}
                />
              ))}
            </div>
          )}
          {asking && (
            <>
              <p className="text-sm">Stop watching this?</p>
              <div className="flex flex-wrap gap-2">
                <LoadingButton
                  isLoading={stop.isPending}
                  onClick={() => stop.mutate()}
                >
                  Stop watching
                </LoadingButton>
                <Button
                  variant="outline"
                  disabled={stop.isPending}
                  onClick={() => {
                    stop.reset()
                    setAfter({ kind: 'kept' })
                  }}
                >
                  Keep, quietly
                </Button>
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error.message}
            </p>
          )}
          {after && after.kind !== 'asking' && (
            <NoticeAfter
              after={after}
              canUndo={
                after.kind === 'quieter' && monitor?.proactivity === after.now
              }
              undoing={undo.isPending}
              onUndo={() => after.kind === 'quieter' && undo.mutate(after.was)}
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}
