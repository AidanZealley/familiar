import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { DATABASE } from '../data-files.ts'
import { flush, flushFolder, restorePending, savedFiles } from './files.ts'

/** Why a snapshot was made. */
export type SnapshotReason =
  | 'nightly'
  | 'manual'
  | 'before-restore'
  | 'before-update'
  /** What a new version that didn't start left behind. */
  | 'failed-update'

/** How many of the automatic ones to keep. The owner's stay until deleted. */
const KEPT: Partial<Record<SnapshotReason, number>> = {
  nightly: 7,
  'before-restore': 3,
  'before-update': 3,
  'failed-update': 1,
}

const FORMAT = 1
const EXTENSION = '.snapshot'

const Details = z.object({
  /** The shape of the file. Another one means a newer Familiar made it. */
  format: z.literal(FORMAT),
  made: z.iso.datetime(),
  // Any text, so an older Familiar can list a newer one's reasons.
  reason: z.string(),
  /** The Familiar that made it, unless that was a source checkout. */
  code: z
    .object({
      version: z.string(),
      /** When its code was committed: versions of `main` have no order. */
      date: z.string().optional(),
    })
    .optional(),
  /** Its Familiars, when they could be read. */
  familiars: z.array(z.object({ id: z.number(), name: z.string() })).optional(),
})
export type SnapshotDetails = z.infer<typeof Details>
export type SnapshotCode = NonNullable<SnapshotDetails['code']>

export const snapshotsDir = (dataDir: string) => join(dataDir, 'snapshots')

/**
 * Saves `dataDir` as one file in its `snapshots` folder and returns its path.
 * Safe while Familiar runs. Hold the maintenance lock: it makes this the
 * folder's only writer.
 *
 * The file is SQLite's own clean copy of the database, with two tables more:
 * `snapshot_files`, everything else that's saved, and `snapshot_details`. It
 * gets its name only once it's complete and on the disk, so a file named
 * `.snapshot` is always whole.
 */
export function createSnapshot(
  dataDir: string,
  reason: SnapshotReason,
  code?: SnapshotCode,
) {
  if (!existsSync(join(dataDir, DATABASE))) {
    throw new Error(`There is nothing to save in ${dataDir} yet.`)
  }
  if (restorePending(dataDir)) {
    throw new Error(
      'A restore was interrupted. Run familiar restart to finish it first.',
    )
  }
  const folder = snapshotsDir(dataDir)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Left by one that was cut off: only one is made at a time.
  for (const name of readdirSync(folder)) {
    if (/\.snapshot\.tmp(-journal)?$/.test(name)) {
      rmSync(join(folder, name), { force: true })
    }
  }

  const made = new Date().toISOString()
  const path = join(
    folder,
    `${made.replace('T', '-').replace(/[:.]/g, '').replace('Z', '')}-${reason}${EXTENSION}`,
  )
  const temporary = `${path}.tmp`
  try {
    // Made first, as SQLite would let others on the machine read its own.
    writeFileSync(temporary, '', { mode: 0o600 })
    const live = new DatabaseSync(join(dataDir, DATABASE), {
      readOnly: true,
      timeout: 5000,
    })
    try {
      live.prepare('VACUUM INTO ?').run(temporary)
    } finally {
      live.close()
    }
    const copy = new DatabaseSync(temporary)
    try {
      copy.exec(`BEGIN;
        CREATE TABLE snapshot_details (details TEXT NOT NULL) STRICT;
        CREATE TABLE snapshot_files (
          path TEXT PRIMARY KEY, mode INTEGER NOT NULL, bytes BLOB NOT NULL
        ) STRICT`)
      const add = copy.prepare('INSERT INTO snapshot_files VALUES (?, ?, ?)')
      for (const file of savedFiles(dataDir)) {
        const from = join(dataDir, file)
        add.run(file, statSync(from).mode & 0o777, readFileSync(from))
      }
      const details: SnapshotDetails = {
        format: FORMAT,
        made,
        reason,
        code,
        familiars: familiarsIn(copy),
      }
      copy
        .prepare('INSERT INTO snapshot_details VALUES (?)')
        .run(JSON.stringify(details))
      copy.exec('COMMIT')
    } finally {
      copy.close()
    }
    flush(temporary)
    renameSync(temporary, path)
    flushFolder(folder)
  } catch (error) {
    rmSync(temporary, { force: true })
    rmSync(`${temporary}-journal`, { force: true })
    throw error
  }
  prune(folder, reason, basename(path))
  return path
}

/**
 * Removes the oldest of `reason` but for `KEPT`, never `newest`, just made.
 * Names start with when they were made, so they sort by age, except that one
 * dated after `newest` is from when the clock was wrong: those go first.
 */
function prune(folder: string, reason: SnapshotReason, newest: string) {
  const kept = KEPT[reason]
  if (kept !== undefined) {
    const others = readdirSync(folder)
      .filter((name) => name.endsWith(`-${reason}${EXTENSION}`))
      .filter((name) => name !== newest)
      .sort()
    const byAge = [
      ...others.filter((name) => name > newest),
      ...others.filter((name) => name < newest),
    ]
    for (const name of byAge.slice(0, Math.max(0, byAge.length + 1 - kept))) {
      rmSync(join(folder, name), { force: true })
    }
  }
}

/** A snapshot's details. Throws if it isn't one this version can read. */
export function readSnapshot(path: string): SnapshotDetails {
  return withSnapshot(path, (_, details) => details)
}

/** Opens the snapshot at `path`, only to read it, for `work`. */
export function withSnapshot<T>(
  path: string,
  work: (db: DatabaseSync, details: SnapshotDetails) => T,
): T {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    let stored: unknown
    try {
      stored = JSON.parse(
        db.prepare('SELECT details FROM snapshot_details').get()!
          .details as string,
      )
    } catch (error) {
      throw new Error(`${path} isn't a snapshot, or it's damaged.`, {
        cause: error,
      })
    }
    const format = (stored as { format?: unknown } | null)?.format
    if (typeof format === 'number' && format > FORMAT) {
      throw new Error(
        `${path} was made by a newer Familiar. Run familiar update, then try again.`,
      )
    }
    const details = Details.safeParse(stored)
    if (!details.success) {
      throw new Error(`${path} isn't a snapshot, or it's damaged.`)
    }
    return work(db, details.data)
  } finally {
    db.close()
  }
}

/** One in the snapshots folder: its details, or why they can't be read. */
export type ListedSnapshot = {
  name: string
  size: number
  details?: SnapshotDetails
  problem?: string
}

/** Every snapshot in `dataDir`, newest first; one that can't be read says why. */
export function listSnapshots(dataDir: string): ListedSnapshot[] {
  const folder = snapshotsDir(dataDir)
  if (!existsSync(folder)) {
    return []
  }
  // Files only: a link could lead anywhere.
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(EXTENSION))
    .map(({ name }) => name)
    .sort()
    .reverse()
    .flatMap((file): ListedSnapshot[] => {
      const path = join(folder, file)
      const name = file.slice(0, -EXTENSION.length)
      const size = statSync(path, { throwIfNoEntry: false })?.size
      if (size === undefined) {
        // Deleted since it was listed.
        return []
      }
      try {
        return [{ name, size, details: readSnapshot(path) }]
      } catch (error) {
        return [{ name, size, problem: (error as Error).message }]
      }
    })
}

/** Where the snapshot `listSnapshots` calls `name` is. */
export const snapshotPath = (dataDir: string, name: string) =>
  join(snapshotsDir(dataDir), `${name}${EXTENSION}`)

/** Deletes the snapshot named `name`. Hold the maintenance lock. */
export const deleteSnapshot = (dataDir: string, name: string) =>
  rmSync(snapshotPath(dataDir, name))

/** The snapshot `target` names: one `listSnapshots` gives, or any file. */
export function findSnapshot(dataDir: string, target: string) {
  const found = [
    join(snapshotsDir(dataDir), `${target}${EXTENSION}`),
    join(snapshotsDir(dataDir), target),
    target,
  ].find((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
  if (!found) {
    throw new Error(
      `There is no snapshot ${target}. Run familiar snapshots to see them.`,
    )
  }
  return found
}

/**
 * What restoring the snapshot at `path` over `dataDir` would do, for telling
 * the owner before they choose.
 */
export function restoreEffect(dataDir: string, path: string) {
  return withSnapshot(path, (db, details) => {
    const row = db
      .prepare("SELECT bytes FROM snapshot_files WHERE path = 'device-id'")
      .get()
    const from =
      row &&
      Buffer.from(row.bytes as Uint8Array)
        .toString()
        .trim()
    const here = join(dataDir, 'device-id')
    const then = new Set(details.familiars?.map(({ id }) => id))
    return {
      /** Another installation made it, so its Familiars aren't these ones. */
      fromAnother:
        from !==
        (existsSync(here) ? readFileSync(here, 'utf8').trim() : undefined),
      /** The Familiars added since, unless either side's couldn't be read. */
      removed: details.familiars
        ? currentFamiliars(dataDir)?.filter(({ id }) => !then.has(id))
        : undefined,
    }
  })
}
export type RestoreEffect = ReturnType<typeof restoreEffect>

/** The Familiars `dataDir` has now, or undefined if they can't be read. */
export function currentFamiliars(dataDir: string) {
  try {
    const db = new DatabaseSync(join(dataDir, DATABASE), { readOnly: true })
    try {
      return familiarsIn(db)
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}

/**
 * The Familiars in a database, read from Pi's tables: opening it through Pi
 * could upgrade it. Only for telling the owner, so undefined if they've moved.
 */
function familiarsIn(db: DatabaseSync): SnapshotDetails['familiars'] {
  try {
    const row = db
      .prepare(
        `SELECT content FROM document_revisions WHERE kind = 'base' AND
          document_id = (SELECT id FROM documents WHERE kind = 'familiar.familiars')
          ORDER BY seq DESC LIMIT 1`,
      )
      .get()
    const { familiars } = z
      .object({
        familiars: z.record(z.string(), z.object({ name: z.string() })),
      })
      .parse(JSON.parse(row!.content as string))
    return Object.entries(familiars).map(([id, { name }]) => ({
      id: Number(id),
      name,
    }))
  } catch {
    return undefined
  }
}
