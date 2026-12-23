import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  applyRestore,
  checkSnapshot,
  createSnapshot,
  finishRestore,
  listSnapshots,
  prepareRestore,
  readSnapshot,
  restorePending,
  savedFiles,
} from './index.ts'

/** How many more changes to the disk succeed before one fails. */
const disk = vi.hoisted(() => ({
  left: Infinity,
  /** A folder on another disk, which nothing can be renamed into. */
  other: undefined as string | undefined,
}))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const failing =
    <A extends unknown[], R>(change: (...args: A) => R) =>
    (...args: A) => {
      if (disk.left-- <= 0) {
        throw new Error('cut off')
      }
      return change(...args)
    }
  const changes = {
    renameSync: failing((from: string, to: string) => {
      const inOther = (path: string) =>
        disk.other !== undefined &&
        real.realpathSync(dirname(path)).startsWith(disk.other)
      if (inOther(from) !== inOther(to)) {
        throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
      }
      real.renameSync(from, to)
    }),
    rmSync: failing(real.rmSync),
    writeFileSync: failing(real.writeFileSync as never),
    copyFileSync: failing(real.copyFileSync),
    mkdirSync: failing(real.mkdirSync as never),
  }
  return { ...real, ...changes, default: { ...real, ...changes } }
})

let dataDir: string
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(dataDir, file)), { recursive: true })
  writeFileSync(join(dataDir, file), text)
}
const database = () => new DatabaseSync(join(dataDir, 'familiar.sqlite'))
/** Everything a snapshot saves, as text by path, with the notes in the database. */
const state = () => {
  const db = database()
  try {
    return {
      notes: db
        .prepare('SELECT note FROM notes')
        .all()
        .map(({ note }) => note),
      tables: db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => name),
      files: Object.fromEntries(
        savedFiles(dataDir)
          .sort()
          .map((file) => [file, readFileSync(join(dataDir, file), 'utf8')]),
      ),
    }
  } finally {
    db.close()
  }
}

beforeEach(() => {
  disk.left = Infinity
  disk.other = undefined
  dataDir = mkdtempSync(join(tmpdir(), 'familiar-snapshots-'))
  const db = database()
  db.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE notes (note TEXT); INSERT INTO notes VALUES ('first')",
  )
  db.close()
  put('settings.json', '{"name":"Willow"}')
  put('vault.key', 'the-key-to-everything')
  put('plugins/tides.ts', 'export default tides')
  put('plugins/lib/moon.ts', 'moon')
})
afterEach(() => {
  disk.left = Infinity
  rmSync(dataDir, { recursive: true, force: true })
})

/** Changes everything a restore should put back. */
const change = () => {
  const db = database()
  db.exec("INSERT INTO notes VALUES ('later')")
  db.close()
  put('settings.json', '{"name":"Wren"}')
  put('auth.json', 'signed in later')
  rmSync(join(dataDir, 'plugins/lib'), { recursive: true })
  put('plugins/lib', 'a file where a folder was')
}

test('a snapshot taken while Familiar writes has its newest messages, and restores everything as it was', () => {
  // Open, so its last write is only in SQLite's write-ahead log.
  const live = database()
  live.exec("INSERT INTO notes VALUES ('just now')")
  expect(existsSync(join(dataDir, 'familiar.sqlite-wal'))).toBe(true)
  const path = createSnapshot(dataDir, 'manual')
  live.close()
  const before = state()
  expect(before.notes).toEqual(['first', 'just now'])

  change()
  expect(state()).not.toEqual(before)
  checkSnapshot(path)
  prepareRestore(dataDir, path)
  applyRestore(dataDir)
  expect(state()).toEqual(before)
  expect(restorePending(dataDir)).toBe(false)
  // The key isn't left readable in the database it travelled in.
  expect(
    readFileSync(join(dataDir, 'familiar.sqlite')).includes('the-key'),
  ).toBe(false)
})

test.each([
  ['', false],
  [', with plugins kept on another disk', true],
])(
  'a restore cut off after any step is finished by the next start, and before it is decided changes nothing%s',
  (_, linked) => {
    if (linked) {
      disk.other = realpathSync(
        mkdtempSync(join(tmpdir(), 'familiar-other-disk-')),
      )
      rmSync(join(dataDir, 'plugins'), { recursive: true })
      symlinkSync(disk.other, join(dataDir, 'plugins'), 'junction')
      put('plugins/tides.ts', 'export default tides')
      put('plugins/lib/moon.ts', 'moon')
    }
    const path = createSnapshot(dataDir, 'manual')
    const wanted = state()
    change()
    const changed = state()
    let decidedAt: number | undefined
    let steps = 0
    for (; ; steps++) {
      // Back to the changed data each time.
      prepareRestore(dataDir, path)
      applyRestore(dataDir)
      change()

      disk.left = steps
      let cutOff = false
      try {
        prepareRestore(dataDir, path)
        applyRestore(dataDir)
      } catch {
        cutOff = true
      }
      disk.left = Infinity
      if (restorePending(dataDir)) {
        decidedAt ??= steps
      }
      finishRestore(dataDir)
      expect(state(), `cut off at step ${steps}`).toEqual(
        decidedAt === undefined ? changed : wanted,
      )
      expect(restorePending(dataDir)).toBe(false)
      if (!cutOff) {
        break
      }
    }
    expect(decidedAt).toBeGreaterThan(0)
    expect(steps).toBeGreaterThan(decidedAt! + 5)
    if (disk.other) {
      rmSync(disk.other, { recursive: true })
    }
    // Dozens of restores, each flushed to the disk: slow on Windows.
  },
  60_000,
)

test('a snapshot cut off while it is made leaves none, and the next one clears up', () => {
  for (let steps = 1; ; steps++) {
    disk.left = steps
    try {
      createSnapshot(dataDir, 'manual')
      break
    } catch {
      disk.left = Infinity
      expect(listSnapshots(dataDir)).toEqual([])
    }
  }
  disk.left = Infinity
  expect(readdirSync(join(dataDir, 'snapshots'))).toHaveLength(1)
})

test('leaves out installed packages and links, and a restore leaves them there', () => {
  const elsewhere = mkdtempSync(join(tmpdir(), 'familiar-elsewhere-'))
  try {
    put('plugins/node_modules/big/index.js', 'big')
    put('files/id/photo.png', 'sent')
    symlinkSync(elsewhere, join(dataDir, 'plugins/linked'), 'junction')
    const path = createSnapshot(dataDir, 'manual')
    expect(savedFiles(dataDir)).toEqual([
      'settings.json',
      'plugins/lib/moon.ts',
      'plugins/tides.ts',
      'vault.key',
    ])

    // A folder that has become a link is replaced, never written through.
    rmSync(join(dataDir, 'plugins/lib'), { recursive: true })
    symlinkSync(elsewhere, join(dataDir, 'plugins/lib'), 'junction')
    prepareRestore(dataDir, path)
    applyRestore(dataDir)
    expect(readdirSync(elsewhere)).toEqual([])
    expect(readFileSync(join(dataDir, 'plugins/lib/moon.ts'), 'utf8')).toBe(
      'moon',
    )
    expect(existsSync(join(dataDir, 'plugins/linked'))).toBe(true)
    expect(existsSync(join(dataDir, 'plugins/node_modules/big/index.js'))).toBe(
      true,
    )
    expect(existsSync(join(dataDir, 'files/id/photo.png'))).toBe(true)
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

test('refuses files that are damaged, from a newer Familiar, or not snapshots, changing nothing', () => {
  const before = state()
  const path = createSnapshot(dataDir, 'manual')
  const edit = (sql: string) => {
    const db = new DatabaseSync(path)
    db.exec(sql)
    db.close()
  }
  edit(
    "INSERT INTO snapshot_files VALUES ('plugins/../../escaped', 420, x'00')",
  )
  expect(() => prepareRestore(dataDir, path)).toThrow('never saves')
  expect(existsSync(join(dataDir, 'restoring.tmp'))).toBe(false)

  edit("UPDATE snapshot_details SET details = json_set(details, '$.format', 2)")
  expect(() => readSnapshot(path)).toThrow('newer Familiar')
  expect(() => readSnapshot(join(dataDir, 'familiar.sqlite'))).toThrow(
    "isn't a snapshot",
  )

  const other = createSnapshot(dataDir, 'manual')
  truncateSync(other, statSync(other).size / 2)
  expect(() => checkSnapshot(other)).toThrow()
  expect(state()).toEqual(before)
})

test('keeps the last three made before restores, and every manual one', () => {
  vi.useFakeTimers()
  try {
    const manual = createSnapshot(dataDir, 'manual')
    const made = Array.from({ length: 5 }, (_, minute) => {
      vi.setSystemTime(Date.now() + (minute + 1) * 60_000)
      return createSnapshot(dataDir, 'before-restore')
    })
    expect([manual, ...made].map((path) => existsSync(path))).toEqual([
      true,
      false,
      false,
      true,
      true,
      true,
    ])
    expect(listSnapshots(dataDir)[0]?.details?.reason).toBe('before-restore')
  } finally {
    vi.useRealTimers()
  }
})

test('a restore onto another disk copies read-only files, and touches nothing else there', () => {
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'familiar-disk-')))
  try {
    chmodSync(join(dataDir, 'plugins/tides.ts'), 0o444)
    const path = createSnapshot(dataDir, 'manual')
    const wanted = state()
    rmSync(join(dataDir, 'plugins'), { recursive: true, force: true })
    symlinkSync(elsewhere, join(dataDir, 'plugins'), 'junction')
    put('files/mine', 'untouched')
    if (process.platform !== 'win32') {
      symlinkSync(
        join(dataDir, 'files/mine'),
        join(elsewhere, 'tides.ts.restoring'),
      )
    }
    disk.other = elsewhere
    prepareRestore(dataDir, path)
    applyRestore(dataDir)
    expect(state()).toEqual(wanted)
    expect(readFileSync(join(dataDir, 'files/mine'), 'utf8')).toBe('untouched')
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

test('a wrong clock never costs the snapshot just made', () => {
  mkdirSync(join(dataDir, 'snapshots'))
  for (const day of [1, 2, 3]) {
    put(`snapshots/2999-01-0${day}-000000000-before-restore.snapshot`, '')
  }
  const made = [0, 1, 2].map(() => {
    const path = createSnapshot(dataDir, 'before-restore')
    const until = Date.now() + 2
    while (Date.now() < until) {
      // Names go by the millisecond.
    }
    return path
  })
  expect(made.every((path) => existsSync(path))).toBe(true)
  expect(listSnapshots(dataDir)).toHaveLength(3)
})

test('lists what is there despite a broken link beside it', () => {
  createSnapshot(dataDir, 'manual')
  symlinkSync(
    join(dataDir, 'gone'),
    join(dataDir, 'snapshots/broken.snapshot'),
    'junction',
  )
  expect(listSnapshots(dataDir)).toHaveLength(1)
})

test("restores plugins when their link's folder is gone", () => {
  const path = createSnapshot(dataDir, 'manual')
  const wanted = state()
  rmSync(join(dataDir, 'plugins'), { recursive: true })
  symlinkSync(join(dataDir, 'gone'), join(dataDir, 'plugins'), 'junction')
  prepareRestore(dataDir, path)
  applyRestore(dataDir)
  expect(state()).toEqual(wanted)
})

test('only the owner can read a snapshot', () => {
  if (process.platform !== 'win32') {
    expect(statSync(createSnapshot(dataDir, 'manual')).mode & 0o777).toBe(0o600)
  }
})
