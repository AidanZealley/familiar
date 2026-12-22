import { defineTool, familiar } from '@familiar-ai/core'
import { z } from 'zod'
import { chunks, reasonOf } from './chunks.ts'
import type { ComputerHost } from './host.ts'
import { EXPORT_TOOL } from './tools.ts'

/** Where the files Familiars export go, such as a folder on the host. */
export type ComputerExports = {
  /**
   * Keeps a file a Familiar exported and answers where, such as its path,
   * once it's complete. `name` and `bytes` come from the computer, so trust
   * neither: the store chooses the place and limits the size. If `bytes`
   * fails, so does this, keeping nothing.
   */
  save(name: string, bytes: AsyncIterable<Uint8Array>): Promise<string>
}

/** The tool that copies a file off the Familiar's computer into `exports`. */
export const exportTool = (host: ComputerHost, exports: ComputerExports) =>
  defineTool({
    name: EXPORT_TOOL,
    description:
      "Copies a finished file from the computer to the host, for tools that run there, and returns its path on the host. The person can't open that path: to give them a file, use send_file. The copy is kept for a day. A relative path starts in the computer's home directory.",
    parameters: z.toJSONSchema(z.object({ path: z.string() })) as object,
    // Running it again only makes another copy.
    replay: 'safe',
    annotations: { destructiveHint: false },
    execute: async ({ path }: { path: string }, api, context) => {
      const id = await familiar(context).familiarId()
      const { read, result } = chunks(host, id, api, context)
      try {
        const { parts } = await read(EXPORT_TOOL, { path })
        const saved = await exports.save(path.split('/').at(-1)!, parts)
        return result(`Exported to ${saved}`)
      } catch (error) {
        return result(`Not exported: ${reasonOf(error, context)}`, true)
      }
    },
  })
