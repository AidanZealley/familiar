import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DataFile } from './data-files.ts'
import { resolvePaths } from './paths.ts'
import { readSettings } from './settings.ts'

const paths = resolvePaths()
const settings = readSettings(paths.dataDir)

/**
 * The installation's configuration, read once. Reading creates nothing: the
 * daemon and sign-in create the data directory before they write to it.
 */
export const config = {
  ...paths,
  ...settings,
  host: process.env.FAMILIAR_HOST ?? '127.0.0.1',
  /** Sent to push services so they can contact the installation's owner. */
  pushContact:
    process.env.FAMILIAR_PUSH_CONTACT ?? 'mailto:familiar@example.com',
}

export const dataPath = (name: DataFile) => resolve(config.dataDir, name)

/** This installation's stable ID; OpenAI identifies the app's logins by it. */
export function deviceId() {
  const path = dataPath('device-id')
  if (!existsSync(path)) {
    writeFileSync(path, randomUUID(), { mode: 0o600 })
  }
  return readFileSync(path, 'utf8').trim()
}
