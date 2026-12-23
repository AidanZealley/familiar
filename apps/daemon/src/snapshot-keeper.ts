import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { lockHeld } from '@familiar-ai/core/node'
import { Hono } from 'hono'
import { maintenanceLock, takeMaintenanceLock } from './cli/maintenance.ts'
import { lastRestore, type LastRestore } from './cli/snapshots.ts'
import { resolvePaths } from './paths.ts'
import {
  deleteSnapshot,
  listSnapshots,
  restoreEffect,
  snapshotPath,
  type RestoreEffect,
} from './snapshots/index.ts'
import { startJob, type Updater } from './updates.ts'

/** Why last night's snapshot isn't there. */
export type NightlyProblem = { at: string; message: string }

/** What the web app's Snapshots page shows. */
export type SnapshotsInfo = {
  /** Newest first. */
  snapshots: {
    name: string
    size: number
    made?: string
    reason?: string
    /** The Familiar that made it, unless that was a source checkout. */
    version?: string
    /** Why it can't be read, and so not restored. */
    problem?: string
  }[]
  nightlyProblem: NightlyProblem | null
  /** Whether this daemon is the service, which a restore stops. */
  service: boolean
  /** The current or last restore, wherever it was started. */
  restore: LastRestore | null
}

type Taken = 'manual' | 'nightly'

/** The data folder's snapshots, as the routes need them. */
export type SnapshotKeeper = {
  dataDir: string
  nightlyProblem(): NightlyProblem | null
  take(reason: Taken): Promise<void>
}

const HOUR = 60 * 60 * 1000
/** Lets Familiar start, and an update or restore see it has, first. */
const FIRST_CHECK = 60 * 1000

/** The last time it was 3am here, when a nightly snapshot fell due. */
function lastNight(now: number) {
  const night = new Date(now)
  night.setHours(3, 0, 0, 0)
  if (night.getTime() > now) {
    night.setDate(night.getDate() - 1)
  }
  return night.getTime()
}

/**
 * Keeps nightly snapshots of `dataDir` for as long as this process runs. It
 * checks each hour whether one was made since the last 3am, rather than
 * waiting for 3am, which a sleeping or stopped machine misses. The snapshots
 * themselves say what's been done; `night`, the last one handled, only saves
 * reading them again.
 */
export function keepSnapshots(
  dataDir: string,
  take: SnapshotKeeper['take'] = (reason) => takeOutside(dataDir, reason),
): SnapshotKeeper {
  let night: number | undefined
  let problem: NightlyProblem | null = null

  const newestNightly = () => {
    const made = listSnapshots(dataDir)
      .filter(({ details }) => details?.reason === 'nightly')
      .map(({ details }) => Date.parse(details!.made))
      // The clock was wrong when one from the future was made.
      .find((made) => made <= Date.now())
    return made === undefined ? 0 : lastNight(made)
  }

  const check = async () => {
    const due = lastNight(Date.now())
    try {
      night ??= newestNightly()
      // While something else runs, the next check does it.
      if (night < due && !lockHeld(maintenanceLock(dataDir))) {
        await take('nightly')
        night = due
        problem = null
      }
    } catch (error) {
      problem = {
        at: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
      }
      console.error(`The nightly snapshot failed: ${problem.message}`)
    }
    // Only once this one's done, so two never run at once.
    setTimeout(check, HOUR).unref()
  }
  setTimeout(check, FIRST_CHECK).unref()

  return { dataDir, nightlyProblem: () => problem, take }
}

/**
 * Runs `familiar snapshot`. In a process of its own, as copying a large
 * database would hold up everything else in this one.
 */
async function takeOutside(dataDir: string, reason: Taken) {
  try {
    await promisify(execFile)(
      process.execPath,
      [
        resolvePaths().cliPath,
        'snapshot',
        ...(reason === 'nightly' ? ['--nightly'] : []),
      ],
      {
        env: { ...process.env, FAMILIAR_DATA_DIR: dataDir },
        windowsHide: true,
      },
    )
  } catch (error) {
    // What it told the terminal, not the command that failed.
    const { stderr } = error as { stderr?: string }
    throw new Error(stderr?.trim() || (error as Error).message, {
      cause: error,
    })
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/**
 * Mounted at `/snapshots`: `GET` the `SnapshotsInfo`, `POST` to take one,
 * and on each, `GET /:name/effect` for what restoring it would do, `DELETE`,
 * and `POST { removes } /:name/restore`, which needs this daemon to be the
 * installed service, and `removes` to be the Familiars it still removes. One thing changes them at a time: the rest answer 409.
 */
export function snapshotRoutes(keeper: SnapshotKeeper, updater: Updater) {
  const { dataDir } = keeper
  const busy = () => lockHeld(maintenanceLock(dataDir))
  const BUSY = {
    error: 'An update, snapshot or restore is already running. Try again soon.',
  }
  return new Hono<{ Variables: { name: string } }>()
    .get('/', (c) =>
      c.json({
        snapshots: listSnapshots(dataDir).map(
          ({ name, size, details, problem }) => ({
            name,
            size,
            made: details?.made,
            reason: details?.reason,
            version: details?.code?.version,
            problem,
          }),
        ),
        nightlyProblem: keeper.nightlyProblem(),
        service: updater.info().service,
        restore: lastRestore(dataDir) ?? null,
      } satisfies SnapshotsInfo),
    )
    .post('/', async (c) => {
      if (busy()) {
        return c.json(BUSY, 409)
      }
      try {
        await keeper.take('manual')
        return c.json({}, 201)
      } catch (error) {
        return c.json({ error: messageOf(error) }, 500)
      }
    })
    .use('/:name/*', async (c, next) => {
      // Only one that's listed, so a name can't lead anywhere else.
      const name = c.req.param('name')
      if (!listSnapshots(dataDir).some((each) => each.name === name)) {
        return c.json({ error: "That snapshot isn't there any more." }, 404)
      }
      c.set('name', name)
      await next()
    })
    .get('/:name/effect', (c) => {
      try {
        return c.json(
          restoreEffect(dataDir, snapshotPath(dataDir, c.get('name'))),
        )
      } catch (error) {
        return c.json({ error: messageOf(error) }, 500)
      }
    })
    .delete('/:name', (c) => {
      if (busy()) {
        return c.json(BUSY, 409)
      }
      try {
        const lock = takeMaintenanceLock(dataDir)
        try {
          deleteSnapshot(dataDir, c.get('name'))
        } finally {
          lock.release()
        }
        return c.json({})
      } catch (error) {
        return c.json({ error: messageOf(error) }, 500)
      }
    })
    .post('/:name/restore', async (c) => {
      if (busy()) {
        return c.json(BUSY, 409)
      }
      // By path, so the command can't take it for another file.
      const path = snapshotPath(dataDir, c.get('name'))
      const { removes } = await c.req
        .json<{ removes?: unknown }>()
        .catch(() => ({ removes: undefined }))
      const info = updater.info()
      try {
        if (
          info.service &&
          !isDeepStrictEqual(removes, removesOf(restoreEffect(dataDir, path)))
        ) {
          return c.json(
            {
              error:
                'Your Familiars have changed since you were asked. Check what restoring removes, then try again.',
            },
            409,
          )
        }
      } catch (error) {
        return c.json({ error: messageOf(error) }, 500)
      }
      const last = lastRestore(dataDir)?.startedAt ?? null
      const answer = startJob(c, info, 'restore', () => updater.restore(path))
      // The one before it, so the page can tell when this one's record is there.
      return answer.status === 202 ? c.json({ last }, 202) : answer
    })
}

/** The Familiars a restore removes, by ID, as the owner agrees to them. */
const removesOf = ({ removed }: RestoreEffect) =>
  removed?.map(({ id }) => id) ?? null
