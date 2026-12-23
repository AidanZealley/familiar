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
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { takeLock } from '@familiar-ai/core/node'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resolvePaths } from '../paths.ts'
import { listSnapshots } from '../snapshots/index.ts'
import { takeMaintenanceLock } from './maintenance.ts'
import { runNpm } from './npm.ts'
import { putBack } from './put-back.ts'
import { openService } from './service/index.ts'
import { lastUpdate, update } from './update.ts'

vi.mock('./npm.ts', () => ({ runNpm: vi.fn() }))
vi.mock('../paths.ts', () => ({ resolvePaths: vi.fn() }))
vi.mock('./service/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./service/index.ts')>()),
  openService: vi.fn(),
}))
vi.mock('./put-back.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./put-back.ts')>()
  return { ...real, putBack: vi.fn(real.putBack) }
})
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))

let root: string
const dataDir = () => resolve(root, 'data')
const modules =
  process.platform === 'win32' ? 'node_modules' : 'lib/node_modules'
/** The package in the global npm prefix `prefix`. */
const packageDir = (prefix = root) => resolve(prefix, modules, 'familiar')
const staging = () => resolve(root, modules, '.familiar-next')
const install = (version: string, prefix = root) => {
  mkdirSync(packageDir(prefix), { recursive: true })
  writeFileSync(
    resolve(packageDir(prefix), 'package.json'),
    JSON.stringify({ version }),
  )
}
/** The version the live package is, as the daemon started from it says. */
const live = () =>
  JSON.parse(readFileSync(resolve(packageDir(), 'package.json'), 'utf8'))
    .version as string
/** The versions that answer once started. */
let starts: (version: string) => boolean
const record = () =>
  JSON.parse(readFileSync(resolve(dataDir(), 'update.json'), 'utf8'))
const fetched = vi.fn()
/** The last package URL fetched. */
const downloaded = () =>
  fetched.mock.calls
    .map(([url]) => url as string)
    .filter((url) => url.endsWith('.tgz'))
    .at(-1)
// What the service is doing, in order, against when the download happened.
const events: string[] = []

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), 'familiar-update-'))
  mkdirSync(dataDir())
  install('0.4.3')
  starts = () => true
  vi.clearAllMocks()
  events.length = 0
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.mocked(resolvePaths).mockReturnValue({
    cliPath: resolve(packageDir(), 'familiar.js'),
    dataDir: dataDir(),
    pluginsDir: '',
    avatarsDir: '',
    webDir: '',
  })
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => true,
    stop: () => events.push('stop'),
    start: () => events.push('start'),
    install: () => events.push('register'),
  } as never)
  vi.mocked(runNpm).mockImplementation((args) => {
    events.push('install')
    install('0.5.0', args[3])
    return ''
  })
  // The daemon, running whatever version is live, if that one starts.
  fetched.mockImplementation(async (url: string) => {
    if (url.endsWith('/api/update')) {
      if (!starts(live())) {
        throw new Error('not listening')
      }
      events.push(`answered ${live()}`)
      return Response.json({ installed: { version: live() } })
    }
    // Each source's pointer.
    if (url.endsWith('/main-build/version.json')) {
      return Response.json({ version: '0.5.0-main.1a2b3c4d' })
    }
    if (url.endsWith('/version.json')) {
      return Response.json({ version: '0.5.0' })
    }
    events.push('download')
    return new Response('package')
  })
  vi.stubGlobal('fetch', fetched)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

test('installs beside the running version, swaps it in, and records the result', async () => {
  await update()
  expect(events).toEqual([
    // Familiar runs until the new version is ready.
    'download',
    'install',
    'stop',
    // The new version's service registration replaces the old one's.
    'register',
    'answered 0.5.0',
  ])
  expect(downloaded()).toBe(
    'https://github.com/AidanZealley/familiar/releases/download/v0.5.0/familiar.tgz',
  )
  expect(vi.mocked(runNpm).mock.lastCall?.[0]).toEqual([
    'install',
    '--global',
    '--prefix',
    staging(),
    resolve(dataDir(), 'update.tgz'),
  ])
  expect(record()).toMatchObject({
    source: 'release',
    from: '0.4.3',
    to: '0.5.0',
    phase: 'done',
  })
  expect(live()).toBe('0.5.0')
  expect(readdirSync(resolve(root, modules))).toEqual(['familiar'])
  expect(existsSync(resolve(dataDir(), 'update.tgz'))).toBe(false)
})

test('stays on the source its version names, unless told to switch', async () => {
  const url = downloaded
  install('0.4.3-main.168a762c')
  await update()
  expect(url()).toMatch(/\/download\/v0\.5\.0-main\.1a2b3c4d\/familiar\.tgz$/)
  await update('release')
  expect(url()).toMatch(/\/download\/v0\.5\.0\/familiar\.tgz$/)
  install('0.4.3')
  await update('main')
  expect(url()).toMatch(/\/download\/v0\.5\.0-main\.1a2b3c4d\/familiar\.tgz$/)
})

test("a version that doesn't answer after starting is rolled back", async () => {
  starts = (version) => version !== '0.5.0'
  await expect(update()).rejects.toThrow(
    "0.5.0 didn't start: It didn't answer after starting. Familiar went back to 0.4.3.",
  )
  expect(events).toEqual([
    'download',
    'install',
    'stop',
    'register',
    'stop',
    'start',
    'answered 0.4.3',
  ])
  expect(live()).toBe('0.4.3')
  expect(readdirSync(resolve(root, modules))).toEqual(['familiar'])
  expect(record()).toMatchObject({ phase: 'failed', to: '0.5.0' })
})

/** Gives Familiar data, with `note` in its database. */
const database = () => new DatabaseSync(resolve(dataDir(), 'familiar.sqlite'))
const write = (note: string) => {
  const db = database()
  db.exec('CREATE TABLE IF NOT EXISTS notes (note TEXT)')
  db.prepare('INSERT INTO notes VALUES (?)').run(note)
  db.close()
}
const notes = (db = database()) => {
  try {
    return db
      .prepare('SELECT note FROM notes')
      .all()
      .map(({ note }) => note)
  } finally {
    db.close()
  }
}
/** Each snapshot's reason and notes. */
const saved = () =>
  Object.fromEntries(
    listSnapshots(dataDir()).map(({ name, details }) => [
      details!.reason,
      notes(
        new DatabaseSync(resolve(dataDir(), 'snapshots', `${name}.snapshot`), {
          readOnly: true,
        }),
      ),
    ]),
  )
/** The service, whose new version changes the data as it starts. */
const upgrading = () =>
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => true,
    stop: () => events.push('stop'),
    start: () => events.push(`start ${live()} on ${notes().join()}`),
    install: () => {
      write('upgraded')
      events.push('register')
    },
  } as never)

test('saves the data before the new version can change it', async () => {
  write('mine')
  upgrading()
  await update()
  expect(notes()).toEqual(['mine', 'upgraded'])
  expect(saved()).toEqual({ 'before-update': ['mine'] })
})

test("a new version that changed the data and then doesn't answer is rolled back with it", async () => {
  write('mine')
  upgrading()
  starts = (version) => version !== '0.5.0'
  await expect(update()).rejects.toThrow(
    'went back to 0.4.3. Your data is as it was before the update.',
  )
  // The old version never starts on data it may not be able to read.
  expect(events.slice(-2)).toEqual(['start 0.4.3 on mine', 'answered 0.4.3'])
  expect(saved()).toEqual({
    'before-update': ['mine'],
    'failed-update': ['mine', 'upgraded'],
  })
  expect(record().error).toContain('Your data is as it was')
})

test("a new version that can't even be started is rolled back too", async () => {
  write('mine')
  vi.mocked(openService).mockReturnValue({
    isRegistered: () => true,
    // Nothing to stop once registering failed.
    stop: () => {
      if (live() === '0.5.0') {
        throw new Error('not loaded')
      }
    },
    start: () => events.push(`start ${live()}`),
    install: () => {
      write('upgraded')
      throw new Error('systemctl failed')
    },
  } as never)
  await expect(update()).rejects.toThrow(
    "0.5.0 didn't start: systemctl failed. Familiar went back to 0.4.3. Your data is as it was",
  )
  expect(events.slice(-2)).toEqual(['start 0.4.3', 'answered 0.4.3'])
  expect(notes()).toEqual(['mine'])
  expect(live()).toBe('0.4.3')
})

test('without room for both, the old data comes before what the new version left', async () => {
  write('mine')
  upgrading()
  starts = (version) => version !== '0.5.0'
  vi.mocked(putBack).mockRejectedValueOnce(new Error('ENOSPC'))
  await expect(update()).rejects.toThrow("There wasn't room to keep")
  expect(notes()).toEqual(['mine'])
  expect(saved()).toEqual({ 'before-update': ['mine'] })
})

test("the old version is put back even if the data can't be", async () => {
  write('mine')
  upgrading()
  starts = (version) => {
    if (version === '0.5.0') {
      // Nothing can be unpacked where a restore prepares.
      for (const name of readdirSync(resolve(dataDir(), 'snapshots'))) {
        writeFileSync(resolve(dataDir(), 'snapshots', name), 'damaged')
      }
      return false
    }
    return true
  }
  await expect(update()).rejects.toThrow(
    /went back to 0\.4\.3\. Your data couldn't be put back.*familiar restore .*-before-update/,
  )
  expect(live()).toBe('0.4.3')
})

test("data that can't be saved cancels the update, and the old version starts again", async () => {
  writeFileSync(resolve(dataDir(), 'familiar.sqlite'), 'not a database')
  await expect(update()).rejects.toThrow('nothing was updated')
  expect(events).toEqual(['download', 'install', 'stop', 'start'])
  expect(live()).toBe('0.4.3')
})

test('a failed download never stops the service', async () => {
  fetched.mockResolvedValue(new Response(null, { status: 404 }))
  await expect(update()).rejects.toThrow("Couldn't find the latest release.")
  expect(events).toEqual([])
  expect(record()).toMatchObject({ phase: 'failed', from: '0.4.3' })
})

test('a failed install never stops the service, and reads back with its log', async () => {
  vi.mocked(runNpm).mockImplementation(() => {
    writeFileSync(resolve(dataDir(), 'update.log'), 'npm error EACCES\n')
    throw new Error('npm failed (243)')
  })
  await expect(update()).rejects.toThrow('npm failed')
  expect(events).toEqual(['download'])
  expect(live()).toBe('0.4.3')
  expect(lastUpdate(dataDir())).toMatchObject({
    phase: 'failed',
    error: 'npm failed (243)',
    log: 'npm error EACCES',
  })
})

test('one update at a time, and an abandoned one reads as interrupted', async () => {
  const lock = takeLock(resolve(dataDir(), 'update.lock'))
  await expect(update()).rejects.toThrow('already running')
  expect(events).toEqual([])

  writeFileSync(
    resolve(dataDir(), 'update.json'),
    JSON.stringify({ source: 'main', from: '0.4.3', phase: 'installing' }),
  )
  expect(lastUpdate(dataDir())?.phase).toBe('installing')
  if (lock.taken) {
    lock.release()
  }
  expect(lastUpdate(dataDir())?.phase).toBe('interrupted')

  // Nor does it read as running while something else, such as a snapshot, is.
  const other = takeMaintenanceLock(dataDir())
  expect(lastUpdate(dataDir())?.phase).toBe('interrupted')
  other.release()
})

test('source checkouts cannot install a second copy through update', async () => {
  vi.mocked(resolvePaths).mockReturnValue({
    cliPath: '/repo/apps/daemon/src/cli.ts',
    dataDir: dataDir(),
    pluginsDir: '',
    avatarsDir: '',
    webDir: '',
  })
  await expect(update()).rejects.toThrow('source checkout')
  expect(fetched).not.toHaveBeenCalled()
})
