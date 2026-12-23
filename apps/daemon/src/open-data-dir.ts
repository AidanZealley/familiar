import { resolve } from 'node:path'
import { lockDataDir } from '@familiar-ai/core/node'
import { ensureDataDir } from './paths.ts'
import { finishRestore } from './snapshots/index.ts'

/**
 * Claims `dataDir` for this process and leaves it ready to use, finishing a
 * restore that was cut off. Call it before importing `daemon.ts`: its
 * `config` reads the settings, which that restore may replace.
 */
export function openDataDir(dataDir: string) {
  ensureDataDir(dataDir)
  lockDataDir(resolve(dataDir, 'daemon.lock'))
  finishRestore(dataDir)
}
