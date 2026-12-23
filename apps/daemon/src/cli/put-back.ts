import { resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { takeLock } from '@familiar-ai/core/node'
import { applyRestore, prepareRestore } from '../snapshots/index.ts'

/** Runs `work` holding the daemon's lock, once a stopped daemon lets it go. */
export async function withDataDir<T>(dataDir: string, work: () => T) {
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

/**
 * Puts the snapshot at `path` back, for a change that didn't work out. Stop
 * the service and hold the maintenance lock.
 */
export async function putBack(dataDir: string, path: string) {
  prepareRestore(dataDir, path)
  await withDataDir(dataDir, () => applyRestore(dataDir))
}
