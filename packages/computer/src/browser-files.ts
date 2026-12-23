import { defineTool, familiar } from '@familiar-ai/core'
import { z } from 'zod'
import { chunks, reasonOf } from './chunks.ts'
import type { ComputerHost } from './host.ts'
import {
  DOWNLOAD_TOOL,
  EXPORT_TOOL,
  IMPORT_TOOL,
  ref,
  UPLOAD_LIMIT,
  UPLOAD_TOOL,
} from './tools.ts'

/**
 * The tools that carry a file between the Familiar's computer, which keeps
 * it, and its browser, which can't reach the computer, so the host passes
 * the bytes across.
 */
export const browserFileTools = (host: ComputerHost) => [
  defineTool({
    name: UPLOAD_TOOL,
    description:
      "Gives a file on the computer to the open page: clicks the element that opens its file chooser, then shows the page as browser_snapshot does. A relative path starts in the computer's home directory. The file must be smaller than 50 MiB.",
    parameters: z.toJSONSchema(z.object({ ref, path: z.string() })) as object,
    exclusive: true,
    annotations: { destructiveHint: true },
    execute: async (args: { ref: string; path: string }, api, context) => {
      const id = await familiar(context).familiarId()
      const { read, write, result } = chunks(host, id, api, context)
      try {
        const file = await read(EXPORT_TOOL, { path: args.path })
        if (file.size >= UPLOAD_LIMIT) {
          return result('Not uploaded: the file is 50 MiB or more.', true)
        }
        await write(UPLOAD_TOOL, file.name, file.parts, { ref: args.ref })
        return result(
          `The page has ${file.name}. It may still need submitting.`,
        )
      } catch (error) {
        return result(`Not uploaded: ${reasonOf(error, context)}`, true)
      }
    },
  }),
  defineTool({
    name: DOWNLOAD_TOOL,
    description:
      "Copies a file the browser downloaded, by the id browser_snapshot lists it with, into the computer's Downloads folder, and returns its path. Waits for it to finish. Never replaces a file there.",
    parameters: z.toJSONSchema(z.object({ id: z.string() })) as object,
    // Running it again only makes another copy.
    replay: 'safe',
    exclusive: true,
    annotations: { destructiveHint: false },
    execute: async ({ id }: { id: string }, api, context) => {
      const { read, write, result } = chunks(
        host,
        await familiar(context).familiarId(),
        api,
        context,
      )
      try {
        const file = await read(DOWNLOAD_TOOL, { id })
        const { structuredContent } = await write(
          IMPORT_TOOL,
          file.name,
          file.parts,
        )
        return result(
          `Downloaded to ${(structuredContent as { path: string }).path}`,
        )
      } catch (error) {
        return result(`Not downloaded: ${reasonOf(error, context)}`, true)
      }
    },
  }),
]
