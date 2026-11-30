import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComputerExports } from '@familiar-ai/computer'

const MB = 1024 * 1024
const DAY_MS = 24 * 60 * 60_000

/**
 * The files Familiars export from their computers, each in a new folder of
 * its own in `dir`, so none replaces another: `dir/<id>/<name>`. The folder
 * is the only record, and this its only writer. The computer supplies bytes
 * and a suggested name, nothing more: not where they go, nor a link or a
 * program. A path is answered only once its file is complete. Everything
 * over a day old is removed before each export and by `clean`.
 */
export function exportFolder(
  dir: string,
  { maxFile = 256 * MB, maxTotal = 2048 * MB } = {},
): ComputerExports & { clean(): Promise<void> } {
  const clean = async () => {
    for (const name of await readdir(dir).catch(() => [])) {
      const made = await stat(join(dir, name)).catch(() => undefined)
      if (made && made.mtimeMs < Date.now() - DAY_MS) {
        await rm(join(dir, name), { recursive: true, force: true })
      }
    }
  }

  /** What's kept now. Exports running at once may pass `maxTotal` by a file each. */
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
    save: async (name, bytes) => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await clean()
      if ((await total()) >= maxTotal) {
        throw new Error(
          'The exports folder is full. Each export is removed after a day.',
        )
      }
      const folder = join(dir, randomUUID())
      const path = join(folder, safeName(name))
      await mkdir(folder, { mode: 0o700 })
      try {
        const file = await open(path, 'wx', 0o600)
        try {
          let size = 0
          for await (const part of bytes) {
            size += part.length
            if (size > maxFile) {
              throw new Error(
                `The file is over ${Math.floor(maxFile / MB)} MB, the most one export may be.`,
              )
            }
            await file.writeFile(part)
          }
        } finally {
          await file.close()
        }
        return path
      } catch (error) {
        await rm(folder, { recursive: true, force: true })
        throw error
      }
    },
  }
}

/** `name` as one plain file name, keeping its end, where the extension is. */
const safeName = (name: string) =>
  name
    .replace(/[^\w.-]/g, '_')
    .slice(-128)
    .replace(/^[.-]+/, '') || 'file'
