import { useMutation, useQuery } from '@tanstack/react-query'
import { BellIcon, EyeIcon, EyeSlashIcon } from '@phosphor-icons/react'
import { useState } from 'react'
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
import { monitorsKey, monitorsQuery } from '@/lib/monitors'
import { MessageImages } from '../../../message-images'
import { NoticeAction } from './components/notice-action'
import { NoticeMenu } from './components/notice-menu'
import type { MonitorNoticeProps } from './types'
import { valuesLine } from './values'

/**
 * A monitor's notice as a card, under a marker saying what it is: `Watching`
 * for a new monitor's announcement, else `Noticed`. The notice never
 * changes; its buttons show how their runs came out, and its menu stops the
 * monitor, while that still exists.
 */
export const MonitorNotice = ({ notice }: MonitorNoticeProps) => {
  const announcement = notice.occurrence === undefined
  const { data: monitors } = useQuery(monitorsQuery(notice.familiar))
  const exists = monitors?.some(({ id }) => id === notice.monitor) ?? false
  const [asking, setAsking] = useState(false)
  const stop = useMutation({
    mutationKey: monitorsKey(notice.familiar),
    mutationFn: () =>
      workspace.monitors.remove(notice.familiar, notice.monitor),
    onSuccess: () => setAsking(false),
  })
  const values = valuesLine(notice.values)

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Marker>
        <MarkerIcon>{announcement ? <EyeIcon /> : <BellIcon />}</MarkerIcon>
        <MarkerContent>{announcement ? 'Watching' : 'Noticed'}</MarkerContent>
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
          {exists && !asking && !stop.isSuccess && (
            <CardAction>
              <NoticeMenu
                title={notice.title}
                announcement={announcement}
                onSeeLess={() => setAsking(true)}
                onStop={() => stop.mutate()}
              />
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">
            {notice.text}
          </p>
          {values && (
            <p className="truncate text-muted-foreground tabular-nums">
              {values}
            </p>
          )}
          {notice.picture && <MessageImages images={[notice.picture]} />}
          {notice.actions.length > 0 && (
            // Hidden, not removed, so a run under way keeps its hourglass.
            <div
              className="flex flex-wrap gap-2"
              hidden={asking || stop.isSuccess}
            >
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
                    setAsking(false)
                  }}
                >
                  Keep
                </Button>
              </div>
            </>
          )}
          {stop.error && (
            <p role="alert" className="text-destructive">
              {stop.error.message}
            </p>
          )}
          {stop.isSuccess && (
            <Marker>
              <MarkerIcon>
                <EyeSlashIcon />
              </MarkerIcon>
              <MarkerContent>Stopped watching</MarkerContent>
            </Marker>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
