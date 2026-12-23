import { defineTool, familiar, type FileStore } from '@familiar-ai/core'
import { z } from 'zod'
import { chunks, reasonOf } from './chunks.ts'
import type { ComputerHost } from './host.ts'
import { IMPORT_TOOL } from './tools.ts'

/** The tool that copies a file a person sent onto the Familiar's computer. */
export const importTool = (host: ComputerHost, files: FileStore) =>
  defineTool({
    name: IMPORT_TOOL,
    description:
      "Copies a file a person sent, by the id its message shows, into the computer's Downloads folder, and returns its path. Never replaces a file there. Sent files are kept for a limited time.",
    parameters: z.toJSONSchema(z.object({ id: z.string() })) as object,
    // Running it again only makes another copy.
    replay: 'safe',
    exclusive: true,
    annotations: { destructiveHint: false },
    execute: async ({ id }: { id: string }, api, context) => {
      const { write, result } = chunks(
        host,
        await familiar(context).familiarId(),
        api,
        context,
      )
      try {
        const file = await files.open(id)
        if (!file) {
          return result(
            'Not imported: that file is no longer kept. Check the id, or ask for the file again.',
            true,
          )
        }
        const { structuredContent } = await write(
          IMPORT_TOOL,
          file.name,
          file.bytes,
        )
        return result(
          `Imported to ${(structuredContent as { path: string }).path}`,
        )
      } catch (error) {
        return result(`Not imported: ${reasonOf(error, context)}`, true)
      }
    },
  })
