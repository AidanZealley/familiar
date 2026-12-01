import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { fileStoreIn, keptFiles } from './kept-files.ts'

async function* parts(...texts: string[]) {
  for (const text of texts) {
    yield new TextEncoder().encode(text)
  }
}

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-kept-'))
  onTestFinished(() => rmSync(dir, { recursive: true }))
  return dir
}

test('each file is its own private file in the folder, whatever its name', async () => {
  const dir = folder()
  const kept = keptFiles(dir, { days: 1 })
  const first = await kept.save('part.gcode', parts('G28\n', 'G90\n'))
  const second = await kept.save('part.gcode', parts('other'))
  expect(first.path).not.toBe(second.path)
  expect(first).toMatchObject({ name: 'part.gcode', size: 8 })
  expect(readFileSync(first.path, 'utf8')).toBe('G28\nG90\n')
  // Windows has no mode bits.
  if (process.platform !== 'win32') {
    expect(statSync(first.path).mode & 0o777).toBe(0o600)
  }

  for (const name of ['..', '../../escape', '..\\escape', '', '.hidden']) {
    const { path } = await kept.save(name, parts('x'))
    expect(dirname(dirname(path))).toBe(dir)
  }
})

test('a failed or oversized file keeps nothing, and a full folder refuses more', async () => {
  const dir = folder()
  const kept = keptFiles(dir, { days: 1, maxFile: 4, maxTotal: 4 })
  await expect(kept.save('big', parts('abc', 'de'))).rejects.toMatchObject({
    code: 'too-large',
  })
  await expect(
    kept.save(
      'broken',
      (async function* () {
        yield* parts('a')
        throw new Error('It slept.')
      })(),
    ),
  ).rejects.toThrow('It slept.')
  expect(readdirSync(dir)).toEqual([])

  await kept.save('fits', parts('abcd'))
  await expect(kept.save('more', parts('e'))).rejects.toMatchObject({
    code: 'full',
  })
})

test('a file opens by its ID until its days are over, and nothing else opens', async () => {
  const dir = folder()
  const files = fileStoreIn(keptFiles(dir, { days: 7 }))
  const ref = await files.save('bracket.stl', parts('solid'))
  const aged = (days: number) => {
    const at = Date.now() / 1000 - days * 24 * 60 * 60
    utimesSync(join(dir, ref.id), at, at)
  }
  writeFileSync(join(dir, 'secret'), 'x')

  aged(6)
  const { bytes, ...found } = (await files.open(ref.id))!
  expect(found).toEqual(ref)
  let text = ''
  for await (const part of bytes) {
    text += new TextDecoder().decode(part)
  }
  expect(text).toBe('solid')
  for (const id of ['..', '', 'secret', `${ref.id}/..`, randomUUID()]) {
    expect(await files.open(id)).toBe(undefined)
  }

  aged(8)
  expect(await files.open(ref.id)).toBe(undefined)
  expect(readdirSync(dir)).toEqual(['secret'])
})
