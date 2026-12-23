import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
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
    // Every folder too, or a power cut could lose a file that's in one, which
    // finishing the restore would take as already moved.
    for (const inside of foldersOf(written)) {
      flushFolder(join(files, inside))
    }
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
    const removed = savedFiles(dataDir).filter((file) => !kept.has(file))
    for (const file of removed) {
      rmSync(join(dataDir, file))
    }
    for (const file of paths) {
      // One that's gone was moved before this was cut off.
      if (at(join(folder, 'files', file))) {
        makeWay(dataDir, file)
        move(join(folder, 'files', file), join(dataDir, file))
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
    // All of it on the disk before what would finish it is gone.
    for (const inside of foldersOf([...removed, ...paths])) {
      const changed = join(dataDir, inside)
      if (existsSync(changed)) {
        flushFolder(changed)
      }
    }
    rmSync(list)
  }
  rmSync(folder, { recursive: true, force: true })
}

/** The folders `files` are in, up to the top one, as paths from it. */
function foldersOf(files: string[]) {
  const folders = new Set(['.'])
  for (const file of files) {
    for (let at = dirname(file); at !== '.'; at = dirname(at)) {
      folders.add(at)
    }
  }
  return folders
}

/**
 * Moves the file at `from` to `to`, which is on another disk when the owner's
 * plugins folder is a link to one. Then it's copied, but still appears at `to`
 * whole, and is gone from `from` only after.
 */
function move(from: string, to: string) {
  try {
    renameSync(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error
    }
    // A new file under a name nothing else has: that folder is the owner's. One
    // left by a cut-off isn't in the snapshot, so the next try removes it.
    const temporary = join(dirname(to), `.${randomUUID()}.restoring`)
    const file = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(file, readFileSync(from))
      // Last, as it may make it read-only.
      fchmodSync(file, statSync(from).mode & 0o777)
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(temporary, to)
    flushFolder(dirname(to))
    rmSync(from)
  }
}

/**
 * Makes the folders `file` goes in, removing anything of another kind in the
 * way. A link inside a saved folder counts, or the file would land wherever
 * it leads.
 */
function makeWay(dataDir: string, file: string) {
  const parts = file.split('/')
  const top = join(dataDir, parts[0]!)
  if (parts.length > 1 && at(top) && !existsSync(top)) {
    // A link whose folder is gone, such as on a disk that's not there now.
    rmSync(top)
  }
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
