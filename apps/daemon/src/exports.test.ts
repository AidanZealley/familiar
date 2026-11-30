import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { exportFolder } from './exports.ts'

async function* parts(...texts: string[]) {
  for (const text of texts) {
    yield new TextEncoder().encode(text)
  }
}

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-exports-'))
  onTestFinished(() => rmSync(dir, { recursive: true }))
  return dir
}

test('each export is its own private file in the folder, whatever its name', async () => {
  const dir = folder()
  const exports = exportFolder(dir)
  const first = await exports.save('part.gcode', parts('G28\n', 'G90\n'))
  const second = await exports.save('part.gcode', parts('other'))
  expect(first).not.toBe(second)
  expect(basename(first)).toBe('part.gcode')
  expect(readFileSync(first, 'utf8')).toBe('G28\nG90\n')
  // Windows has no mode bits.
  if (process.platform !== 'win32') {
    expect(statSync(first).mode & 0o777).toBe(0o600)
  }

  for (const name of ['..', '../../escape', '..\\escape', '', '.hidden']) {
    const path = await exports.save(name, parts('x'))
    expect(dirname(dirname(path))).toBe(dir)
  }
})

test('a failed or oversized export keeps nothing, and a full folder refuses more', async () => {
  const dir = folder()
  const exports = exportFolder(dir, { maxFile: 4, maxTotal: 4 })
  await expect(exports.save('big', parts('abc', 'de'))).rejects.toThrow(/over/)
  await expect(
    exports.save(
      'broken',
      (async function* () {
        yield* parts('a')
        throw new Error('It slept.')
      })(),
    ),
  ).rejects.toThrow('It slept.')
  expect(readdirSync(dir)).toEqual([])

  await exports.save('fits', parts('abcd'))
  await expect(exports.save('more', parts('e'))).rejects.toThrow(/full/)
})

test('cleaning removes only exports over a day old', async () => {
  const dir = folder()
  const exports = exportFolder(dir)
  const kept = await exports.save('new', parts('x'))
  const old = join(dir, 'old')
  mkdirSync(old)
  const twoDaysAgo = Date.now() / 1000 - 2 * 24 * 60 * 60
  utimesSync(old, twoDaysAgo, twoDaysAgo)
  await exports.clean()
  expect(readdirSync(dir).map((name) => join(dir, name))).toEqual([
    dirname(kept),
  ])
})
