import type { FamiliarSummary } from '@familiar-ai/client'
import { queryOptions } from '@tanstack/react-query'
import { formatRelativeDay, formatTime } from './format'
import { check } from './http'

export type Snapshot = {
  name: string
  size: number
  made?: string
  reason?: string
  /** Why it can't be read, and so not restored. */
  problem?: string
}

/** The current or last restore, as the daemon reports it. */
export type LastRestore = {
  /** When its snapshot was made, once that's been read. */
  made?: string
  /** Only `restoring` stops Familiar. */
  phase: 'checking' | 'restoring' | 'done' | 'failed' | 'interrupted'
  error?: string
  startedAt: string
  endedAt?: string
}

export type SnapshotsInfo = {
  /** Newest first. */
  snapshots: Snapshot[]
  /** Why last night's isn't there. */
  nightlyProblem: { at: string; message: string } | null
  /** Whether the daemon is the service, which a restore stops. */
  service: boolean
  restore: LastRestore | null
}

/** What restoring a snapshot would do. */
export type RestoreEffect = {
  /** Another installation made it, so its Familiars aren't these ones. */
  fromAnother: boolean
  /** The Familiars added since; missing if they couldn't be compared. */
  removed?: Pick<FamiliarSummary, 'id' | 'name'>[]
}

const reasons: Record<string, string> = {
  nightly: 'Nightly',
  manual: 'Taken by you',
  'before-update': 'Before an update',
  'before-restore': 'Before a restore',
  'failed-update': 'After a failed update',
}
/** Why it was made; a newer Familiar may have reasons this one doesn't know. */
export const reasonOf = ({ reason = '' }: Snapshot) =>
  reasons[reason] ?? 'Automatic'

/** When a snapshot was made: `Yesterday, 03:00`. */
export const formatMade = (made: string) => {
  const at = Date.parse(made)
  return `${formatRelativeDay(at)}, ${formatTime(at)}`
}
/** What to call it: when it was made, else its file's name. */
export const titleOf = ({ made, name }: Snapshot) =>
  made ? formatMade(made) : name

export const isRestoring = (restore: LastRestore | null | undefined) =>
  restore?.phase === 'checking' || restore?.phase === 'restoring'

async function fetchInfo(): Promise<SnapshotsInfo | null> {
  const response = await fetch('/api/snapshots')
  if (response.status === 404) {
    return null
  }
  await check(response)
  return (await response.json()) as SnapshotsInfo
}

/**
 * The snapshots, and the current or last restore. Null where nothing serves
 * them: a host that keeps its own. Polled while a restore runs, through the
 * daemon's restart: a failed poll keeps the last answer, so it keeps polling
 * until the daemon is back.
 */
export const snapshotsQuery = queryOptions({
  queryKey: ['snapshots'],
  queryFn: fetchInfo,
  retry: false,
  refetchInterval: (query) =>
    isRestoring(query.state.data?.restore) ? 1000 : false,
})

const urlOf = (name: string) => `/api/snapshots/${encodeURIComponent(name)}`

export const restoreEffectQuery = (name: string) =>
  queryOptions({
    queryKey: ['restore-effect', name],
    queryFn: async () => {
      const response = await fetch(`${urlOf(name)}/effect`)
      await check(response)
      return (await response.json()) as RestoreEffect
    },
    // Familiars may have been added since it was last asked.
    gcTime: 0,
  })

export const takeSnapshot = async () =>
  check(await fetch('/api/snapshots', { method: 'POST' }))

export const deleteSnapshot = async (name: string) =>
  check(await fetch(urlOf(name), { method: 'DELETE' }))

/** How long a restore's job may take to record that it started. */
const START_LIMIT_MS = 60_000

/**
 * Starts restoring `name`, as its own job beside the daemon, once its owner
 * has agreed to lose the Familiars in `effect`. Resolves with what the daemon
 * says once its record shows this restore, not `last`, the one before it: a
 * quick one may have ended by then. Throws if the daemon refuses, or still
 * answers after `START_LIMIT_MS` without one.
 */
export async function startRestore(
  name: string,
  { removed }: RestoreEffect,
  last?: string,
) {
  const limit = Date.now() + START_LIMIT_MS
  let response: Response | undefined
  try {
    response = await fetch(`${urlOf(name)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ removes: removed?.map(({ id }) => id) ?? null }),
    })
  } catch {
    // The restore can stop the daemon before its answer arrives: wait and see.
  }
  let before: string | null = last ?? null
  if (response) {
    await check(response)
    // As the daemon had it: another device may have restored since this asked.
    ;({ last: before } = (await response.json()) as { last: string | null })
  }
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    // No answer means the restore has stopped the daemon, for as long as
    // replacing its data takes.
    const info = await fetchInfo().catch(() => undefined)
    if (info?.restore && info.restore.startedAt !== before) {
      return info
    }
    if (info && Date.now() > limit) {
      throw new Error(
        "The restore didn't start. Run familiar logs on the machine it runs on to see why.",
      )
    }
  }
}
