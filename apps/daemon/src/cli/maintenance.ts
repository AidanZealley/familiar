import { resolve } from 'node:path'
import { takeLock } from '@familiar-ai/core/node'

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
