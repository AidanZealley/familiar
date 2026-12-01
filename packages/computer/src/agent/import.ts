import { link, mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { basename, join, parse } from 'node:path'

const DAY_MS = 24 * 60 * 60_000

/** The hidden file `copy` is written to until it's complete. */
const partOf = (copy: string) => `.import-${copy}.part`

/**
 * Writes part of the file `copy` into `dir` at `offset`. A copy starts at
 * offset 0, which also removes those left unfinished over a day. Once
 * `done`, it takes `name`, numbered if that's taken, and its path is the
 * answer: nothing is replaced, and nothing incomplete is named.
 */
export async function writePart(
  dir: string,
  {
    copy,
    name,
    offset,
    blob,
    done,
  }: {
    copy: string
    name: string
    offset: number
    blob: string
    done: boolean
  },
) {
  if (offset === 0) {
    await mkdir(dir, { recursive: true })
    await removeUnfinished(dir)
  }
  const part = join(dir, partOf(copy))
  const file = await open(part, offset === 0 ? 'w' : 'r+')
  try {
    const bytes = Buffer.from(blob, 'base64')
    for (let at = 0; at < bytes.length;) {
      const { bytesWritten } = await file.write(
        bytes,
        at,
        bytes.length - at,
        offset + at,
      )
      at += bytesWritten
    }
  } finally {
    await file.close()
  }
  return done ? place(part, dir, name) : undefined
}

/** Gives `part` the first free name like `name`, as its path. */
async function place(part: string, dir: string, name: string) {
  const { name: stem, ext } = parse(basename(name) || 'file')
  for (let number = 1; ; number++) {
    const path = join(
      dir,
      number === 1 ? `${stem}${ext}` : `${stem}-${number}${ext}`,
    )
    try {
      // Unlike a rename, fails if the name is taken.
      await link(part, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        continue
      }
      throw error
    }
    await rm(part)
    return path
  }
}

async function removeUnfinished(dir: string) {
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    if (/^\.import-.*\.part$/.test(name)) {
      const { mtimeMs } = await stat(path)
      if (mtimeMs < Date.now() - DAY_MS) {
        await rm(path, { force: true })
      }
    }
  }
}
