import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComputerExports } from '@familiar-ai/computer'
import { FILE_LIMITS, FileError, type FileStore } from '@familiar-ai/core'

const MB = 1024 * 1024
const DAY_MS = 24 * 60 * 60_000
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/**
 * Files kept for `days`, each in a new folder of its own in `dir`, so none
 * replaces another: `dir/<id>/<name>`. The folder is the only record, and
 * this its only writer. Whoever saves supplies bytes and a suggested name,
 * nothing more: not where they go, nor a link or a program. An ID is
 * answered only once its file is complete, and it never changes. Those kept
 * their time are removed as the folder is next used, and by `clean`.
 */
export function keptFiles(
  dir: string,
  {
    days,
    maxFile = FILE_LIMITS.bytes as number,
    maxTotal = 2048 * MB,
  }: { days: number; maxFile?: number; maxTotal?: number },
) {
  const clean = async () => {
    for (const id of await readdir(dir).catch(() => [])) {
      const made = await stat(join(dir, id)).catch(() => undefined)
      if (made && made.mtimeMs < Date.now() - days * DAY_MS) {
        await rm(join(dir, id), { recursive: true, force: true })
      }
    }
  }

  /** What's kept now. Saves running at once may pass `maxTotal` by a file each. */
  const total = async () => {
    const files = await readdir(dir, { recursive: true })
    const sizes = await Promise.all(
      files.map((file) =>
        stat(join(dir, file)).then(
          (found) => (found.isFile() ? found.size : 0),
          () => 0,
        ),
      ),
    )
    return sizes.reduce((sum, size) => sum + size, 0)
  }

  return {
    clean,
    save: async (suggested: string, bytes: AsyncIterable<Uint8Array>) => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await clean()
      if ((await total()) >= maxTotal) {
        throw new FileError(
          'full',
          `There is no room for more. Each file is removed after ${days === 1 ? 'a day' : `${days} days`}.`,
        )
      }
      const id = randomUUID()
      const name = safeName(suggested)
      const path = join(dir, id, name)
      await mkdir(join(dir, id), { mode: 0o700 })
      try {
        const file = await open(path, 'wx', 0o600)
        let size = 0
        try {
          for await (const part of bytes) {
            size += part.length
            if (size > maxFile) {
              throw new FileError(
                'too-large',
                `The file is over ${Math.floor(maxFile / MB)} MB, the most one may be.`,
              )
            }
            await file.writeFile(part)
          }
        } finally {
          await file.close()
        }
        return { id, name, size, path }
      } catch (error) {
        await rm(join(dir, id), { recursive: true, force: true })
        throw error
      }
    },
    /** A kept file. `id` may come from anyone, so only a UUID is looked up. */
    find: async (id: string) => {
      if (!UUID.test(id)) {
        return undefined
      }
      await clean()
      const [name] = await readdir(join(dir, id)).catch(() => [])
      if (name === undefined) {
        return undefined
      }
      const path = join(dir, id, name)
      return { id, name, size: (await stat(path)).size, path }
    },
  }
}

export type KeptFiles = ReturnType<typeof keptFiles>

/** `kept` as where Familiars' exports go. */
export const exportsIn = (kept: KeptFiles): ComputerExports => ({
  save: async (name, bytes) => (await kept.save(name, bytes)).path,
})

/** `kept` as where the files sent in chat are kept. */
export const fileStoreIn = (kept: KeptFiles): FileStore => ({
  save: async (name, bytes) => {
    const { path: _, ...ref } = await kept.save(name, bytes)
    return ref
  },
  open: async (id) => {
    const found = await kept.find(id)
    if (!found) {
      return undefined
    }
    const { path, ...ref } = found
    return { ...ref, bytes: read(path) }
  },
})

/** A file's bytes, opened only once they're read, a megabyte at a time. */
async function* read(path: string): AsyncIterable<Uint8Array> {
  yield* createReadStream(path, { highWaterMark: MB })
}

/** `name` as one plain file name, keeping its end, where the extension is. */
const safeName = (name: string) =>
  name
    .replace(/[^\w.-]/g, '_')
    .slice(-128)
    .replace(/^[.-]+/, '') || 'file'
