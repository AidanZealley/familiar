import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { SAVED } from '../data-files.ts'

/**
 * The files in `dataDir` a snapshot copies as they are, as paths from it with
 * `/` on every platform. Links inside a folder are left alone, as are
 * installed packages, which are large and may suit only this machine.
 */
export function savedFiles(dataDir: string): string[] {
  const within = (folder: string): string[] =>
    readdirSync(join(dataDir, folder), { withFileTypes: true })
      .filter(({ name }) => name !== 'node_modules')
      .flatMap((entry) => {
        const path = `${folder}/${entry.name}`
        return entry.isDirectory() ? within(path) : entry.isFile() ? [path] : []
      })
  return SAVED.flatMap((name) => {
    // Followed if it's a link: the owner may keep their plugins elsewhere.
    const found = statSync(join(dataDir, name), { throwIfNoEntry: false })
    return found?.isDirectory() ? within(name) : found?.isFile() ? [name] : []
  })
}

/**
 * Whether `path` is one `savedFiles` could give. A snapshot may come from
 * anywhere, so restoring one checks that it writes nowhere else.
 */
export function isSavedPath(path: string) {
  const parts = path.split('/')
  return (
    (SAVED as string[]).includes(parts[0]!) &&
    !/[\\:\0]/.test(path) &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..')
  )
}

/** The folder a decided restore is in until it's finished (see restore.ts). */
export const decided = (dataDir: string) => join(dataDir, 'restoring')

/** Whether a restore was decided but isn't finished. */
export const restorePending = (dataDir: string) => existsSync(decided(dataDir))

/** What's at `path` itself, not what a link there leads to. */
export const at = (path: string) => lstatSync(path, { throwIfNoEntry: false })

/** Waits until the file at `path` is on the disk, so a power cut can't lose it. */
export function flush(path: string) {
  const file = openSync(path, 'r+')
  try {
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
}

/** The same for a folder's list of names. Windows has no such thing. */
export function flushFolder(path: string) {
  if (process.platform === 'win32') {
    return
  }
  const folder = openSync(path, 'r')
  try {
    fsyncSync(folder)
  } finally {
    closeSync(folder)
  }
}
