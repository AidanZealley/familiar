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
      "Copies a finished file from the computer to the host, for tools that run there, and returns its path on the host. The copy is kept for a day. A relative path starts in the computer's home directory.",
    parameters: z.toJSONSchema(z.object({ path: z.string() })) as object,
    // Running it again only makes another copy.
    replay: 'safe',
    annotations: { destructiveHint: false },
    execute: async ({ path }: { path: string }, api, context) => {
      const id = await familiar(context).familiarId()
      const { call, result } = chunks(host, id, EXPORT_TOOL, api, context)

      async function* bytes() {
        for (let offset = 0; ;) {
          const { content } = await call({ path, offset })
          const chunk = content.find(
            (block) => block.type === 'resource',
          )?.resource
          if (!chunk || !('blob' in chunk)) {
            throw new Error('The computer sent no file.')
          }
          if (!chunk.blob) {
            return
          }
          const part = Uint8Array.from(atob(chunk.blob), (char) =>
            char.charCodeAt(0),
          )
          offset += part.length
          yield part
        }
      }

      try {
        const saved = await exports.save(path.split('/').at(-1)!, bytes())
        return result(`Exported to ${saved}`)
      } catch (error) {
        return result(`Not exported: ${reasonOf(error, context)}`, true)
      }
    },
  })
