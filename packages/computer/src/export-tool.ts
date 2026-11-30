import { defineTool, familiar } from '@familiar-ai/core'
import { z } from 'zod'
import type { ComputerHost } from './host.ts'
import { shorten } from './shorten.ts'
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
      const signal = context.abortSignal
      // What the computer says besides the bytes, such as that it just woke.
      let notes = ''

      async function* bytes() {
        for (let offset = 0; ;) {
          const result = await host.call(
            id,
            EXPORT_TOOL,
            { path, offset },
            signal,
            () => void api.details({ waiting: true }, context).catch(() => {}),
          )
          const text = result.content
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('\n')
          if (result.isError) {
            throw new Error(text)
          }
          if (text && !notes.includes(text)) {
            notes = shorten(`${notes}${text}\n\n`, 'end')
          }
          const chunk = result.content.find(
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
        return {
          output: [{ type: 'text', text: `${notes}Exported to ${saved}` }],
        }
      } catch (error) {
        // Stopped, or the host is closing: Pi reports that itself.
        if (signal?.aborted) {
          throw error
        }
        const reason = error instanceof Error ? error.message : String(error)
        return {
          output: [
            {
              type: 'text',
              text: shorten(`${notes}Not exported: ${reason}`, 'end'),
            },
          ],
          isError: true,
        }
      }
    },
  })
