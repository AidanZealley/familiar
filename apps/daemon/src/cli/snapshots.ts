import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout } from 'node:timers/promises'
import { takeLock } from '@familiar-ai/core/node'
import { DATABASE } from '../data-files.ts'
import { ensureDataDir, resolvePaths } from '../paths.ts'
import { readSettings } from '../settings.ts'
import {
  applyRestore,
  checkSnapshot,
  createSnapshot,
  currentFamiliars,
  discardRestore,
  findSnapshot,
  finishRestore,
  listSnapshots,
  prepareRestore,
  readSnapshot,
  savedFiles,
  snapshotsDir,
  type SnapshotCode,
  type SnapshotDetails,
} from '../snapshots/index.ts'
import { takeMaintenanceLock, uninterrupted } from './maintenance.ts'
import { openService, waitForService } from './service/index.ts'
import { installedPackage } from './update.ts'

/** The code running now, as a snapshot records it. */
function runningCode(cliPath: string): SnapshotCode | undefined {
  const installed = installedPackage(cliPath)
  return installed && { version: installed.version, date: installed.codeDate }
}

const when = (made: string) =>
  new Date(made).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

export function snapshot() {
  const { dataDir, cliPath } = resolvePaths()
  if (!existsSync(join(dataDir, DATABASE))) {
    throw new Error(`There is nothing to save in ${dataDir} yet.`)
  }
  const lock = takeMaintenanceLock(dataDir)
  try {
    const path = createSnapshot(dataDir, 'manual', runningCode(cliPath))
    console.log(`Saved ${path} (${megabytes(statSync(path).size)}).`)
    console.log(
      'It holds your chats, and your logins with the key to them. Keep it private.',
    )
  } finally {
    lock.release()
  }
}

export function snapshots() {
  const { dataDir } = resolvePaths()
  const all = listSnapshots(dataDir)
  if (!all.length) {
    console.log('No snapshots yet. Run familiar snapshot to take one.')
    return
  }
  for (const { name, size, details, problem } of all) {
    console.log(
      details
        ? `${name}  ${when(details.made)}  ${megabytes(size)}${details.code ? `  ${details.code.version}` : ''}`
        : `${name}  ${problem}`,
    )
  }
  console.log(
    `\nRestore one with familiar restore <name>. They're in ${snapshotsDir(dataDir)}.`,
  )
}

export type RestoreOptions = {
  /** Don't ask first. */
  yes?: boolean
  /** Go on when the current data is too damaged to snapshot. */
  evenIfDamaged?: boolean
}

/**
 * Replaces Familiar's data with a snapshot's. Everything that can be checked
 * or prepared is, while Familiar still runs; then it stops, saves the
 * current data as a snapshot, swaps the files and starts. If it doesn't
 * answer, the data it had goes back the same way.
 */
export async function restore(target: string, options: RestoreOptions = {}) {
  const { dataDir, cliPath } = resolvePaths()
  const path = findSnapshot(dataDir, target)
  const details = readSnapshot(path)
  const code = runningCode(cliPath)
  refuseNewer(details, code)
  ensureDataDir(dataDir)
  const lock = takeMaintenanceLock(dataDir)
  try {
    checkSnapshot(path)
    // Unpacked before asking, as it says which machine it's from, and
    // before anything here could be pruned.
    prepareRestore(dataDir, path)
    try {
      explain(dataDir, details)
      if (!options.yes && !(await confirmed())) {
        console.log('Nothing was changed.')
        return
      }
      await uninterrupted('restore', () =>
        replaceData(dataDir, code, options.evenIfDamaged ?? false),
      )
    } finally {
      discardRestore(dataDir)
    }
  } finally {
    lock.release()
  }
}

/** Refuses a snapshot whose data this code may be too old to read. */
function refuseNewer({ code: from }: SnapshotDetails, code?: SnapshotCode) {
  if (
    from?.date &&
    code?.date &&
    Date.parse(from.date) > Date.parse(code.date)
  ) {
    throw new Error(
      `That snapshot is from Familiar ${from.version}, which is newer than this one, ${code.version}. Run familiar update, or install ${from.version}, then restore it.`,
    )
  }
}

/** Says what restoring the prepared snapshot changes. */
function explain(dataDir: string, details: SnapshotDetails) {
  const here = existsSync(join(dataDir, DATABASE))
  const moving =
    deviceIn(join(dataDir, 'restoring.tmp', 'files')) !== deviceIn(dataDir)
  if (moving) {
    // Its Familiars aren't these ones, and nor are their computers, which
    // go by the installation's ID (see `computerHostId`).
    console.log(
      `This is another installation's snapshot, from ${when(details.made)}. Stop Familiar there first, or both will send your reminders. Its Familiars' computers start empty here.`,
    )
    if (here) {
      console.log(
        'It replaces everything here: Familiars, chats, memory, schedules, settings, logins and plugins. Computers here are left in Docker, unused. What you have now is saved as a snapshot first.',
      )
    }
    return
  }
  console.log(
    `This puts Familiar back to ${when(details.made)}. Everything since then is replaced: chats, memory, schedules, settings, logins and plugins.`,
  )
  if (!here) {
    return
  }
  console.log('What you have now is saved as a snapshot first.')
  const then = new Set(details.familiars?.map(({ id }) => id))
  const added = currentFamiliars(dataDir)?.filter(({ id }) => !then.has(id))
  if (!details.familiars || !added) {
    console.log(
      "Couldn't compare the Familiars. Any added since are removed, and their computers and files are deleted for good.",
    )
  } else if (added.length) {
    console.log(
      `Added since, so removed: ${added.map(({ name }) => name).join(', ')}. Their computers and the files on them are deleted for good.`,
    )
  }
  console.log(
    'A computer given to another Familiar since then is deleted for good too.',
  )
}

const deviceIn = (folder: string) => {
  const path = join(folder, 'device-id')
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined
}

async function confirmed() {
  if (!process.stdin.isTTY) {
    throw new Error('Add --yes to restore without being asked.')
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    const answer = await terminal.question('Restore it? [y/N]: ')
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    terminal.close()
  }
}

/** Swaps the prepared restore in, with Familiar stopped, and starts it. */
async function replaceData(
  dataDir: string,
  code: SnapshotCode | undefined,
  evenIfDamaged: boolean,
) {
  const service = openService(resolvePaths())
  // Registered, not running: one that keeps crashing is between the two.
  const registered = service.isRegistered()
  const port = readSettings(dataDir, {}).port
  if (registered) {
    service.stop()
  }
  let before: string | undefined
  try {
    before = await withDataDir(dataDir, () => {
      // An earlier one that was cut off, so what's saved now is whole.
      finishRestore(dataDir)
      const saved = saveCurrent(dataDir, code, evenIfDamaged)
      applyRestore(dataDir)
      return saved
    })
  } catch (error) {
    if (registered) {
      service.start()
    }
    throw error
  }
  if (!registered) {
    console.log('Restored. Run familiar to set up and start the service.')
    return
  }
  service.start()
  const restored = readSettings(dataDir, {}).port
  try {
    await waitForService(restored, 30)
  } catch (error) {
    if (!before) {
      throw error
    }
    service.stop()
    prepareRestore(dataDir, before)
    await withDataDir(dataDir, () => applyRestore(dataDir))
    service.start()
    await waitForService(port, 30)
    throw new Error(
      "Familiar didn't answer with that snapshot, so it went back to the data it had. Run familiar logs to see why.",
      { cause: error },
    )
  }
  console.log('Restored, and Familiar is running.')
  if (before) {
    console.log(`To undo it: familiar restore ${basename(before, '.snapshot')}`)
  }
  if (restored !== port) {
    console.log(
      `Familiar is now on port ${restored}. Run familiar to publish it on your tailnet again.`,
    )
  }
}

/**
 * Saves the current data as a snapshot and returns its path, or undefined
 * without any. Too damaged for that, its files are copied aside as they are,
 * if the owner said to go on.
 */
function saveCurrent(
  dataDir: string,
  code: SnapshotCode | undefined,
  evenIfDamaged: boolean,
) {
  if (!existsSync(join(dataDir, DATABASE))) {
    return undefined
  }
  try {
    return createSnapshot(dataDir, 'before-restore', code)
  } catch (error) {
    if (!evenIfDamaged) {
      throw new Error(
        `Couldn't save the current data first, so nothing was changed: ${error instanceof Error ? error.message : String(error)}. If it's damaged, add --even-if-damaged to copy it aside as it is and go on.`,
        { cause: error },
      )
    }
    const aside = join(
      snapshotsDir(dataDir),
      `damaged-${new Date().toISOString().replace(/[:.]/g, '')}`,
    )
    const database = ['', '-wal', '-shm', '-journal']
      .map((suffix) => DATABASE + suffix)
      .filter((name) => existsSync(join(dataDir, name)))
    for (const file of [...database, ...savedFiles(dataDir)]) {
      mkdirSync(dirname(join(aside, file)), { recursive: true, mode: 0o700 })
      copyFileSync(join(dataDir, file), join(aside, file))
    }
    console.log(`Copied the damaged data to ${aside}.`)
    return undefined
  }
}

/** Runs `work` holding the daemon's lock, once a stopped daemon lets it go. */
async function withDataDir<T>(dataDir: string, work: () => T) {
  for (let attempt = 0; ; attempt++) {
    const lock = takeLock(resolve(dataDir, 'daemon.lock'))
    if (lock.taken) {
      try {
        return work()
      } finally {
        lock.release()
      }
    }
    if (attempt === 5) {
      throw new Error(
        `Familiar is still running${lock.holder ? ` (process ${lock.holder})` : ''}. Stop it first.`,
      )
    }
    await setTimeout(500)
  }
}
