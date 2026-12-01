import { defineTool, familiar, type FileStore } from '@familiar-ai/core'
import { z } from 'zod'
import { chunks, reasonOf } from './chunks.ts'
import type { ComputerHost } from './host.ts'
import { FILE_CHUNK, IMPORT_TOOL } from './tools.ts'

/** The tool that copies a file a person sent onto the Familiar's computer. */
export const importTool = (host: ComputerHost, files: FileStore) =>
  defineTool({
    name: IMPORT_TOOL,
    description:
      "Copies a file a person sent, by the id its message shows, into the computer's Downloads folder, and returns its path. Never replaces a file there. Sent files are kept for a limited time.",
    parameters: z.toJSONSchema(z.object({ id: z.string() })) as object,
    // Running it again only makes another copy.
    replay: 'safe',
    annotations: { destructiveHint: false },
    execute: async ({ id }: { id: string }, api, context) => {
      const { call, result } = chunks(
        host,
        await familiar(context).familiarId(),
        IMPORT_TOOL,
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
        const { name } = file
        const copy = crypto.randomUUID()
        let offset = 0
        for await (const bytes of file.bytes) {
          for (let at = 0; at < bytes.length; at += FILE_CHUNK) {
            const part = bytes.subarray(at, at + FILE_CHUNK)
            const blob = toBase64(part)
            await call({ copy, name, offset, blob, done: false })
            offset += part.length
          }
        }
        const { structuredContent } = await call({
          copy,
          name,
          offset,
          blob: '',
          done: true,
        })
        return result(
          `Imported to ${(structuredContent as { path: string }).path}`,
        )
      } catch (error) {
        return result(`Not imported: ${reasonOf(error, context)}`, true)
      }
    },
  })

/** A piece at a time, as a call takes only so many arguments. */
function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 32_768) {
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768))
  }
  return btoa(text)
}
