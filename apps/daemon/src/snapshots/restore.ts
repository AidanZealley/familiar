import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DATABASE } from '../data-files.ts'
import {
  at,
  decided,
  flush,
  flushFolder,
  isSavedPath,
  savedFiles,
} from './files.ts'
import { withSnapshot } from './snapshot.ts'

/**
 * Restoring replaces many files, which can't happen all at once, so it's
 * done as a database commits: everything is prepared in `restoring.tmp`, then
 * renamed `restoring`, which decides it. From then on `finishRestore` swaps
 * the files in. Its steps are safe to repeat, and Familiar runs it before it
 * opens anything, so one that was cut off is always finished, never half used.
 */
const preparing = (dataDir: string) => join(dataDir, 'restoring.tmp')

/** The paths a restore puts in place, removed once they all are. */
const LIST = 'files.json'

/** Throws unless the snapshot at `path` is whole. Reads all of it. */
export function checkSnapshot(path: string) {
  withSnapshot(path, (db) => {
    let result: unknown
    try {
      result = db.prepare('PRAGMA integrity_check').get()?.integrity_check
    } catch (error) {
      result = error instanceof Error ? error.message : String(error)
    }
    if (result !== 'ok') {
      throw new Error(`${path} is damaged: ${String(result)}`)
    }
  })
}

/**
 * Unpacks the snapshot at `path` beside `dataDir`'s files, changing none of
 * them, so running out of room here costs nothing. Hold the maintenance lock.
 */
export function prepareRestore(dataDir: string, path: string) {
  const folder = preparing(dataDir)
  discardRestore(dataDir)
  try {
    mkdirSync(folder, { mode: 0o700 })
    const files = join(folder, 'files')
    mkdirSync(files)
    const written = withSnapshot(path, (db) => {
      const paths: string[] = []
      for (const row of db
        .prepare('SELECT path, mode, bytes FROM snapshot_files')
        .iterate()) {
        const file = String(row.path)
        if (!isSavedPath(file)) {
          throw new Error(`${path} holds a file Familiar never saves: ${file}`)
        }
        const to = join(files, file)
        mkdirSync(dirname(to), { recursive: true })
        writeFileSync(to, row.bytes as Uint8Array, { mode: 0o600 })
        flush(to)
        chmodSync(to, Number(row.mode) & 0o777)
        paths.push(file)
      }
      return paths
    })
    const database = join(files, DATABASE)
    copyFileSync(path, database)
    chmodSync(database, 0o600)
    const db = new DatabaseSync(database)
    try {
      // Overwritten, not only forgotten: they hold the key to the secrets.
      db.exec(`PRAGMA secure_delete = ON;
        DROP TABLE snapshot_files; DROP TABLE snapshot_details`)
    } finally {
      db.close()
    }
    flush(database)
    writeFileSync(join(folder, LIST), JSON.stringify(written))
    flush(join(folder, LIST))
    flushFolder(folder)
  } catch (error) {
    discardRestore(dataDir)
    throw error
  }
}

/** Forgets a restore that was prepared but not decided. */
export const discardRestore = (dataDir: string) =>
  rmSync(preparing(dataDir), { recursive: true, force: true })

/** Puts the prepared restore in place. Hold the daemon's lock. */
export function applyRestore(dataDir: string) {
  renameSync(preparing(dataDir), decided(dataDir))
  flushFolder(dataDir)
  finishRestore(dataDir)
}

/** Finishes the restore that was decided, if there is one. Hold the daemon's lock. */
export function finishRestore(dataDir: string) {
  const folder = decided(dataDir)
  const list = join(folder, LIST)
  if (existsSync(list)) {
    const paths = JSON.parse(readFileSync(list, 'utf8')) as string[]
    const kept = new Set(paths)
    for (const file of savedFiles(dataDir)) {
      if (!kept.has(file)) {
        rmSync(join(dataDir, file))
      }
    }
    for (const file of paths) {
      // One that's gone was moved before this was cut off.
      if (at(join(folder, 'files', file))) {
        makeWay(dataDir, file)
        renameSync(join(folder, 'files', file), join(dataDir, file))
      }
    }
    const database = join(folder, 'files', DATABASE)
    if (existsSync(database)) {
      // SQLite would apply the old database's unfinished writes to the new one.
      for (const suffix of ['-wal', '-shm', '-journal']) {
        rmSync(join(dataDir, DATABASE + suffix), { force: true })
      }
      renameSync(database, join(dataDir, DATABASE))
    }
    flushFolder(dataDir)
    rmSync(list)
  }
  rmSync(folder, { recursive: true, force: true })
}

/**
 * Makes the folders `file` goes in, removing anything of another kind in the
 * way. A link inside a saved folder counts, or the file would land wherever
 * it leads.
 */
function makeWay(dataDir: string, file: string) {
  const parts = file.split('/')
  for (let depth = 2; depth < parts.length; depth++) {
    const folder = join(dataDir, ...parts.slice(0, depth))
    if (at(folder)?.isDirectory() === false) {
      rmSync(folder)
    }
  }
  mkdirSync(dirname(join(dataDir, file)), { recursive: true })
  if (at(join(dataDir, file))?.isDirectory()) {
    rmSync(join(dataDir, file), { recursive: true })
  }
}
