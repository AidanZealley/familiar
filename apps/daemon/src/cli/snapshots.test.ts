import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { takeLock } from '@familiar-ai/core/node'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resolvePaths } from '../paths.ts'
import { openService, waitForService } from './service/index.ts'
import { lastRestore, restore, snapshot } from './snapshots.ts'

vi.mock('../paths.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../paths.ts')>()),
  resolvePaths: vi.fn(),
}))
vi.mock('./service/index.ts', () => ({
  openService: vi.fn(),
  waitForService: vi.fn(),
}))
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))

let root: string
const dataDir = () => join(root, 'data')
/** What the service did, with the name it had each time it started. */
const events: string[] = []
let registered: boolean
const name = () =>
  JSON.parse(readFileSync(join(dataDir(), 'settings.json'), 'utf8')).name
const rename = (name: string) =>
  writeFileSync(join(dataDir(), 'settings.json'), JSON.stringify({ name }))
const install = (version: string, codeDate: string) =>
  writeFileSync(
    join(root, 'node_modules/familiar/package.json'),
    JSON.stringify({ version, codeDate }),
  )
/** Stores who the Familiars are, as Pi does. */
const familiars = (names: Record<number, string>) => {
  const db = new DatabaseSync(join(dataDir(), 'familiar.sqlite'))
  db.prepare(
    "INSERT INTO document_revisions SELECT 1, count(*), 'base', ? FROM document_revisions",
  ).run(
    JSON.stringify({
      familiars: Object.fromEntries(
        Object.entries(names).map(([id, name]) => [id, { name }]),
      ),
    }),
  )
  db.close()
}
const said = () => vi.mocked(console.log).mock.calls.flat().join('\n')
const taken = () =>
  readdirSync(join(dataDir(), 'snapshots'))
    .filter((file) => file.endsWith('.snapshot'))
    .sort()

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'familiar-restore-'))
  mkdirSync(dataDir())
  mkdirSync(join(root, 'node_modules/familiar'), { recursive: true })
  install('0.7.0', '2026-12-20T10:00:00Z')
  vi.clearAllMocks()
  vi.mocked(waitForService).mockReset()
  events.length = 0
  registered = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.mocked(resolvePaths).mockReturnValue({
    dataDir: dataDir(),
    cliPath: join(root, 'node_modules/familiar/familiar.js'),
  } as never)
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => registered,
    stop: () => events.push('stop'),
    start: () => events.push(`start ${name()}`),
  } as never)
  const db = new DatabaseSync(join(dataDir(), 'familiar.sqlite'))
  db.exec(`CREATE TABLE documents (id INTEGER, kind TEXT);
    CREATE TABLE document_revisions (document_id INTEGER, seq INTEGER, kind TEXT, content TEXT);
    INSERT INTO documents VALUES (1, 'familiar.familiars')`)
  db.close()
  familiars({ 11: 'Willow' })
  rename('Willow')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** A snapshot of Willow, with Wren there now. */
const willow = () => {
  snapshot()
  rename('Wren')
  return taken()[0]!.replace('.snapshot', '')
}

test('restores with Familiar stopped, keeping what was there to go back to', async () => {
  await restore(willow(), { yes: true })
  expect(events).toEqual(['stop', 'start Willow'])
  const undo = taken().find((file) => file.includes('before-restore'))!
  expect(said()).toContain(`familiar restore ${undo.replace('.snapshot', '')}`)

  await restore(undo, { yes: true })
  expect(name()).toBe('Wren')
})

test("puts the data back when Familiar doesn't answer with the snapshot's", async () => {
  vi.mocked(waitForService).mockRejectedValueOnce(new Error('no answer'))
  await expect(restore(willow(), { yes: true })).rejects.toThrow(
    'went back to the data it had',
  )
  expect(events).toEqual(['stop', 'start Willow', 'stop', 'start Wren'])
})

test("puts the data back when the snapshot's settings can't be read, or the service won't start", async () => {
  const good = willow()
  writeFileSync(join(dataDir(), 'settings.json'), '{"port":"none"}')
  snapshot()
  const bad = taken()
    .find((file) => !file.startsWith(good))!
    .replace('.snapshot', '')
  rename('Wren')
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => true,
    stop: () => events.push('stop'),
    start: () => events.push('start'),
  } as never)
  await expect(restore(bad, { yes: true })).rejects.toThrow('went back')
  expect(name()).toBe('Wren')

  const start = vi.fn().mockImplementationOnce(() => {
    throw new Error('systemctl failed')
  })
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => true,
    stop: () => {},
    start,
  } as never)
  await expect(restore(good, { yes: true })).rejects.toThrow('went back')
  expect(start).toHaveBeenCalledTimes(2)
  expect(name()).toBe('Wren')
}, 60_000)

test('refuses a snapshot from newer code before stopping anything', async () => {
  const taken = willow()
  install('0.6.0', '2026-12-01T10:00:00Z')
  await expect(restore(taken, { yes: true })).rejects.toThrow(
    'from Familiar 0.7.0, which is newer',
  )
  expect(events).toEqual([])
  expect(name()).toBe('Wren')
})

test('names the Familiars a restore removes, as their computers go for good', async () => {
  const taken = willow()
  familiars({ 11: 'Willow', 35: 'Quill' })
  await restore(taken, { yes: true })
  expect(said()).toContain('Added since, so removed: Quill.')
})

test('asks first, so without a terminal it needs --yes', async () => {
  await expect(restore(willow())).rejects.toThrow('--yes')
  expect(events).toEqual([])
  expect(name()).toBe('Wren')
  expect(existsSync(join(dataDir(), 'restoring.tmp'))).toBe(false)
  expect(lastRestore(dataDir())).toBeUndefined()
})

test('records how a restore goes, for the web app to follow', async () => {
  const taken = willow()
  const during: unknown[] = []
  vi.mocked(waitForService).mockImplementationOnce(async () => {
    during.push(lastRestore(dataDir())?.phase)
  })
  await restore(taken, { yes: true })
  expect(during).toEqual(['restoring'])
  expect(lastRestore(dataDir())).toMatchObject({
    snapshot: taken,
    phase: 'done',
  })

  install('0.6.0', '2026-12-01T10:00:00Z')
  await expect(restore(taken, { yes: true })).rejects.toThrow()
  expect(lastRestore(dataDir())).toMatchObject({
    phase: 'failed',
    error: expect.stringContaining('newer than this one'),
  })

  // Its process gone part way, as in a power cut.
  const file = join(dataDir(), 'restore.json')
  writeFileSync(file, JSON.stringify({ snapshot: taken, phase: 'restoring' }))
  expect(lastRestore(dataDir())?.phase).toBe('interrupted')
}, 60_000)

test('changes nothing while Familiar runs outside its service, or an update runs', async () => {
  const taken = willow()
  registered = false
  const daemon = takeLock(join(dataDir(), 'daemon.lock'))
  await expect(restore(taken, { yes: true })).rejects.toThrow('still running')
  if (daemon.taken) {
    daemon.release()
  }
  const update = takeLock(join(dataDir(), 'update.lock'))
  await expect(restore(taken, { yes: true })).rejects.toThrow('already running')
  expect(() => snapshot()).toThrow('already running')
  if (update.taken) {
    update.release()
  }
  expect(name()).toBe('Wren')
  await restore(taken, { yes: true })
  expect(name()).toBe('Willow')
}, 60_000)

test('data too damaged to save stops a restore, unless told to go on, which copies it aside', async () => {
  const taken = willow()
  writeFileSync(join(dataDir(), 'familiar.sqlite'), 'not a database')
  await expect(restore(taken, { yes: true })).rejects.toThrow(
    '--even-if-damaged',
  )
  expect(events).toEqual(['stop', 'start Wren'])

  await restore(taken, { yes: true, evenIfDamaged: true })
  expect(name()).toBe('Willow')
  const aside = readdirSync(join(dataDir(), 'snapshots')).find((file) =>
    file.startsWith('damaged-'),
  )!
  expect(
    readFileSync(
      join(dataDir(), 'snapshots', aside, 'familiar.sqlite'),
      'utf8',
    ),
  ).toBe('not a database')
})

test('moves to a machine with no data yet, saying to stop the old one', async () => {
  writeFileSync(join(dataDir(), 'device-id'), 'old-machine')
  snapshot()
  const file = join(root, 'moved.snapshot')
  writeFileSync(file, readFileSync(join(dataDir(), 'snapshots', taken()[0]!)))
  rmSync(dataDir(), { recursive: true })
  registered = false
  await restore(file, { yes: true })
  expect(name()).toBe('Willow')
  expect(said()).toContain('Stop Familiar there first')
  expect(said()).toContain('Run familiar to set up')
})
