import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { lockHeld, takeLock } from '@familiar-ai/core/node'
import { finishRestore, restorePending } from '../snapshots/index.ts'
import { withDataDir } from './put-back.ts'

/**
 * Held by whatever is changing the installation: an update, a snapshot or a
 * restore, one at a time. Named for the update, which older versions take.
 */
export const maintenanceLock = (dataDir: string) =>
  resolve(dataDir, 'update.lock')

/** Takes the maintenance lock, or throws while something else holds it. */
export function takeMaintenanceLock(dataDir: string) {
  const lock = takeLock(maintenanceLock(dataDir))
  if (!lock.taken) {
    throw new Error(
      `An update, snapshot or restore is already running${lock.holder ? ` (process ${lock.holder})` : ''}.`,
    )
  }
  // Holding it proves nothing else runs, so whatever these say does was cut
  // off. Left as they are, they'd read as this one's progress.
  try {
    for (const name of ['update.json', 'restore.json']) {
      const file = resolve(dataDir, name)
      const record = readJson<{ phase: string }>(file)
      if (record && !isFinal(record.phase)) {
        keepRecord(file, { ...record, phase: 'interrupted' })
      }
    }
  } catch (error) {
    // The daemon takes it too, and would hold it until it exits.
    lock.release()
    throw error
  }
  return lock
}

/**
 * Takes the maintenance lock for `work` on the settings or logins, so a
 * restore can't replace them halfway. A nightly snapshot holds it for only a
 * moment, so this waits a little first.
 */
export async function withMaintenanceLock<T>(
  dataDir: string,
  work: () => T | Promise<T>,
) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!lockHeld(maintenanceLock(dataDir))) {
      break
    }
    await setTimeout(250)
  }
  const lock = takeMaintenanceLock(dataDir)
  try {
    if (restorePending(dataDir)) {
      // It would replace what `work` writes when it's finished.
      await withDataDir(dataDir, () => finishRestore(dataDir))
    }
    return await work()
  } finally {
    lock.release()
  }
}

const isFinal = (phase: string) =>
  ['done', 'failed', 'interrupted'].includes(phase)

function readJson<T>(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/**
 * Keeps `record` in `file`, for the daemon to show how the work is going,
 * from now and through each change. Hold the maintenance lock.
 */
export function keepRecord<T extends object>(file: string, record: T) {
  const write = (change: Partial<T>) => {
    Object.assign(record, change)
    // Whole or not at all: the daemon reads it at any moment.
    writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  write({})
  return write
}

/**
 * The record in `file`, if there is one. Work that stopped part way, its
 * process gone, reads as `interrupted`, which the next to take the lock stores.
 */
export function readRecord<T extends { phase: string }>(
  dataDir: string,
  file: string,
): (Omit<T, 'phase'> & { phase: T['phase'] | 'interrupted' }) | undefined {
  // The lock before the record: work writes its last phase before it lets
  // go, so a held lock and an unfinished record mean it's still running.
  const running = lockHeld(maintenanceLock(dataDir))
  const record = readJson<T>(file)
  return (
    record && {
      ...record,
      phase: isFinal(record.phase) || running ? record.phase : 'interrupted',
    }
  )
}

/**
 * Runs `work`, which stops the service, to its end: Ctrl-C or a closed
 * terminal waits for it, so it never leaves Familiar stopped.
 */
export async function uninterrupted<T>(
  what: 'update' | 'restore',
  work: () => Promise<T>,
) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const wait = () =>
    console.log(`Finishing the ${what}, so Familiar is left running.`)
  for (const signal of signals) {
    process.on(signal, wait)
  }
  try {
    return await work()
  } finally {
    for (const signal of signals) {
      process.off(signal, wait)
    }
  }
}
