import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { takeLock } from '@familiar-ai/core/node'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  keepSnapshots,
  snapshotRoutes,
  type SnapshotsInfo,
} from './snapshot-keeper.ts'
import { createSnapshot, listSnapshots } from './snapshots/index.ts'
import type { UpdateInfo } from './updates.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

let dataDir: string
const reasons = () => listSnapshots(dataDir).map((each) => each.details?.reason)
/** Takes them here, as a process of its own doesn't see the test's clock. */
const take = vi.fn(async (reason: 'manual' | 'nightly') => {
  createSnapshot(dataDir, reason)
})
/** Something else changing the installation. */
const holdLock = () => {
  const lock = takeLock(join(dataDir, 'update.lock'))
  return () => lock.taken && lock.release()
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'familiar-keeper-'))
  const db = new DatabaseSync(join(dataDir, 'familiar.sqlite'))
  db.exec('CREATE TABLE notes (text TEXT)')
  // Windows can't delete one that's open.
  db.close()
  take.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dataDir, { recursive: true, force: true })
})

const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30)
const fakeClock = (now: Date) =>
  vi.useFakeTimers({ now, toFake: ['setTimeout', 'clearTimeout', 'Date'] })

test('takes one snapshot a night, soon after 3am or once Familiar is back', async () => {
  // Off at 3am, so it catches up as it starts.
  fakeClock(at(10, 9))
  keepSnapshots(dataDir, take)
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(take).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(17 * HOUR)
  expect(take).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(2 * HOUR)
  expect(take).toHaveBeenCalledTimes(2)
  vi.clearAllTimers()

  // A restart sees last night's is there.
  keepSnapshots(dataDir, take)
  await vi.advanceTimersByTimeAsync(3 * HOUR)
  expect(take).toHaveBeenCalledTimes(2)
})

test('keeps the last seven nightly snapshots, and every one the owner took', async () => {
  fakeClock(at(1, 9))
  createSnapshot(dataDir, 'manual')
  keepSnapshots(dataDir, take)
  await vi.advanceTimersByTimeAsync(9 * 24 * HOUR)
  expect(take).toHaveBeenCalledTimes(10)
  expect(reasons()).toEqual([...Array(7).fill('nightly'), 'manual'])
})

test('says why a nightly snapshot failed, and tries again each hour', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fakeClock(at(10, 9))
  take.mockRejectedValueOnce(new Error('database or disk is full'))
  const keeper = keepSnapshots(dataDir, take)
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(keeper.nightlyProblem()?.message).toBe('database or disk is full')
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(keeper.nightlyProblem()).toBeNull()
  expect(reasons()).toEqual(['nightly'])
})

test('waits its turn while an update runs', async () => {
  const release = holdLock()
  fakeClock(at(10, 9))
  const keeper = keepSnapshots(dataDir, take)
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(take).not.toHaveBeenCalled()
  expect(keeper.nightlyProblem()).toBeNull()
  release()
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(take).toHaveBeenCalledOnce()
})

test('takes them in a process of its own, saying what went wrong there', async () => {
  const keeper = keepSnapshots(dataDir)
  await keeper.take('nightly')
  await keeper.take('manual')
  expect(reasons()).toEqual(['manual', 'nightly'])
  rmSync(join(dataDir, 'familiar.sqlite'))
  await expect(keeper.take('manual')).rejects.toThrow(/^There is nothing to/)
}, 60_000)

test('the routes list, take, delete and restore, one thing at a time', async () => {
  const info: UpdateInfo = {
    installed: { version: '0.7.0', source: 'release' },
    service: true,
    last: null,
    started: '',
  }
  const updater = {
    info: () => info,
    available: async () => ({}),
    start: vi.fn(),
    restart: vi.fn(),
    restore: vi.fn(),
  }
  const app = snapshotRoutes(
    { dataDir, nightlyProblem: () => null, take },
    updater,
  )
  const send = async (method: string, path: string, body?: object) =>
    (await app.request(path, { method, body: body && JSON.stringify(body) }))
      .status
  const list = async () =>
    (await (await app.request('/')).json()) as SnapshotsInfo

  expect(await send('POST', '/')).toBe(201)
  const { name } = (await list()).snapshots[0]!
  expect(await list()).toMatchObject({
    snapshots: [{ reason: 'manual', made: expect.any(String) }],
    service: true,
    restore: null,
  })

  // A name that isn't listed leads nowhere, however it's spelled.
  writeFileSync(join(dataDir, 'mine.snapshot'), '')
  expect(await send('DELETE', '/..%2Fmine')).toBe(404)
  expect(await send('POST', '/..%2Fmine/restore')).toBe(404)
  expect(await send('GET', '/gone/effect')).toBe(404)

  const release = holdLock()
  expect(await send('POST', '/')).toBe(409)
  expect(await send('DELETE', `/${name}`)).toBe(409)
  expect(await send('POST', `/${name}/restore`)).toBe(409)
  release()

  info.service = false
  expect(await send('POST', `/${name}/restore`)).toBe(400)
  expect(updater.restore).not.toHaveBeenCalled()
  info.service = true
  // Not what the owner was told: here, which Familiars go isn't known.
  expect(await send('POST', `/${name}/restore`, { removes: [7] })).toBe(409)
  expect(await send('POST', `/${name}/restore`, { removes: null })).toBe(202)
  expect(updater.restore).toHaveBeenCalledExactlyOnceWith(
    join(dataDir, 'snapshots', `${name}.snapshot`),
  )

  expect(await send('DELETE', `/${name}`)).toBe(200)
  expect((await list()).snapshots).toEqual([])
})
