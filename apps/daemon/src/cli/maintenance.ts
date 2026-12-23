import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { lockHeld, takeLock } from '@familiar-ai/core/node'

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
  return lock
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
 * process gone, reads as `interrupted`; that is never stored.
 */
export function readRecord<T extends { phase: string }>(
  dataDir: string,
  file: string,
): (Omit<T, 'phase'> & { phase: T['phase'] | 'interrupted' }) | undefined {
  // The lock before the record: work writes its last phase before it lets
  // go, so a held lock and an unfinished record mean it's still running.
  const running = lockHeld(maintenanceLock(dataDir))
  let record: T
  try {
    record = JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  const final = record.phase === 'done' || record.phase === 'failed'
  return { ...record, phase: final || running ? record.phase : 'interrupted' }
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
