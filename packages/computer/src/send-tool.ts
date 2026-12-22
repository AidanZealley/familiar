import { defineTool, familiar } from '@familiar-ai/core'
import { z } from 'zod'
import { chunks, reasonOf } from './chunks.ts'
import type { ComputerHost } from './host.ts'
import { EXPORT_TOOL } from './tools.ts'

/** The tool that gives the person a file from the Familiar's computer. */
export const sendTool = (host: ComputerHost) =>
  defineTool({
    name: 'send_file',
    description:
      "Gives the person a finished file from the computer: attaches it to your reply, where they can download it on any device. They get it when your reply is posted, so finish with one. For several files that belong together, send one archive. A relative path starts in the computer's home directory.",
    parameters: z.toJSONSchema(z.object({ path: z.string() })) as object,
    // Running it again only keeps another copy; the reply carries one.
    replay: 'safe',
    annotations: { destructiveHint: false },
    execute: async ({ path }: { path: string }, api, context) => {
      const services = familiar(context)
      const { read, result } = chunks(
        host,
        await services.familiarId(),
        api,
        context,
      )
      try {
        const { parts } = await read(EXPORT_TOOL, { path })
        const { name } = await services.attachFile(
          path.split('/').at(-1)!,
          parts,
        )
        return result(`Attached ${name} to your reply.`)
      } catch (error) {
        return result(`Not sent: ${reasonOf(error, context)}`, true)
      }
    },
  })
