import { CameraIcon, WarningIcon } from '@phosphor-icons/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { LoadingButton } from '@/components/loading-button'
import { StatusDot } from '@/components/status-dot'
import { FieldError } from '@/components/ui/field'
import { queryClient } from '@/lib/familiar'
import { formatAgo } from '@/lib/format'
import {
  isRestoring,
  snapshotsQuery,
  startRestore,
  takeSnapshot,
  type RestoreEffect,
  type Snapshot,
} from '@/lib/snapshots'
import { DeleteDialog } from './components/delete-dialog'
import { RestoreDialog } from './components/restore-dialog'
import { RestoreProgress } from './components/restore-progress'
import { RestoreResult } from './components/restore-result'
import { SnapshotRow } from './components/snapshot-row'

/** The snapshot a dialog is about; kept once closed, as it animates out. */
type Asking = { about: 'restore' | 'delete'; snapshot: Snapshot; open: boolean }

/**
 * Every snapshot, newest first, and taking, restoring and deleting them.
 * A restore is followed from the daemon's record of it, so a reload or
 * another device shows the same.
 */
export const Snapshots = () => {
  const { data: info } = useQuery(snapshotsQuery)
  const [asking, setAsking] = useState<Asking>()
  const take = useMutation({
    mutationFn: takeSnapshot,
    onSettled: () => queryClient.invalidateQueries(snapshotsQuery),
  })
  const start = useMutation({
    mutationFn: ({ name, effect }: { name: string; effect: RestoreEffect }) =>
      startRestore(name, effect, info?.restore?.startedAt),
    onSuccess: (started) => {
      queryClient.setQueryData(snapshotsQuery.queryKey, started)
      // A quick one is over before its record is seen running.
      if (started.restore?.phase === 'done') {
        window.location.reload()
      }
    },
  })
  const phase = info?.restore?.phase
  const running = isRestoring(info?.restore)

  // Everything on the page is from before the restore, so it starts again.
  const watched = useRef(false)
  useEffect(() => {
    if (running) {
      watched.current = true
    } else if (watched.current && phase === 'done') {
      window.location.reload()
    }
  }, [running, phase])

  if (!info) {
    return null
  }
  const { snapshots, nightlyProblem, restore } = info
  if (start.isPending || running) {
    return <RestoreProgress />
  }
  const latest = snapshots.find(({ made }) => made)?.made
  const ask = (about: Asking['about'], snapshot: Snapshot) =>
    setAsking({ about, snapshot, open: true })
  const close = () => setAsking((each) => each && { ...each, open: false })

  return (
    <div className="flex flex-col gap-4">
      {nightlyProblem && (
        <div
          role="alert"
          className="flex items-start gap-2 border border-destructive/40 bg-destructive/5 p-3"
        >
          <WarningIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">
              The nightly snapshot failed
            </span>
            <span className="text-xs wrap-anywhere text-muted-foreground">
              {nightlyProblem.message}
            </span>
            <span className="text-xs text-muted-foreground">
              Familiar tries again every hour.
            </span>
          </div>
        </div>
      )}
      {restore && <RestoreResult restore={restore} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-sm">
          <StatusDot tone={nightlyProblem ? 'bad' : latest ? 'ok' : 'off'} />
          {latest
            ? `Last snapshot ${formatAgo(Date.parse(latest))}`
            : 'No snapshots yet'}
        </span>
        <LoadingButton
          variant="outline"
          isLoading={take.isPending}
          onClick={() => take.mutate()}
        >
          <CameraIcon />
          Take snapshot
        </LoadingButton>
      </div>
      <FieldError>{take.error?.message ?? start.error?.message}</FieldError>
      {snapshots.length > 0 && (
        <ul className="divide-y border-y">
          {snapshots.map((snapshot) => (
            <SnapshotRow
              key={snapshot.name}
              snapshot={snapshot}
              onRestore={() => ask('restore', snapshot)}
              onDelete={() => ask('delete', snapshot)}
            />
          ))}
        </ul>
      )}
      {asking?.about === 'restore' && (
        <RestoreDialog
          key={asking.snapshot.name}
          snapshot={asking.snapshot}
          service={info.service}
          open={asking.open}
          onClose={close}
          onRestore={(effect) => {
            close()
            start.mutate({ name: asking.snapshot.name, effect })
          }}
        />
      )}
      {asking?.about === 'delete' && (
        <DeleteDialog
          key={asking.snapshot.name}
          snapshot={asking.snapshot}
          open={asking.open}
          onClose={close}
        />
      )}
    </div>
  )
}
