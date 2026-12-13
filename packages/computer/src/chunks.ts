import type {
  Context,
  JsonObject,
  ToolExecutionApi,
} from '@familiar-ai/core/extensions'
import type { FamiliarId } from '@familiar-ai/core'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { ComputerHost } from './host.ts'
import { shorten } from './shorten.ts'
import { FILE_CHUNK, partOf, type AgentFile } from './tools.ts'

/**
 * A file copied to or from a part of `familiar`'s computer, or between
 * them, in many calls, for the one tool result the Familiar sees. `call`
 * throws what a failed call says. `result` is the result, `said`, then
 * anything the computer said besides, such as that it just woke, or a page.
 */
export function chunks(
  host: ComputerHost,
  familiar: FamiliarId,
  api: ToolExecutionApi,
  context: Context,
) {
  let notes = ''
  const call = async (
    tool: string,
    args: JsonObject,
  ): Promise<CallToolResult> => {
    const result = await host.call(
      familiar,
      tool,
      args,
      context.abortSignal,
      // The chat shows it, as "Waiting for you to hand back".
      () =>
        void api
          .details({ waiting: true, part: partOf(tool) }, context)
          .catch(() => {}),
    )
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
    if (result.isError) {
      throw new Error(text)
    }
    if (text && !notes.includes(text)) {
      notes = shorten(`${notes}${text}\n\n`, 'start')
    }
    return result
  }
  return {
    /**
     * Opens a file that `tool` reads in parts, such as `EXPORT_TOOL`: the
     * first is read now, and the rest as `parts` is.
     */
    read: async (tool: string, args: JsonObject) => {
      const part = async (offset: number) => {
        const { content, structuredContent } = await call(tool, {
          ...args,
          offset,
        })
        const chunk = content.find(
          (block) => block.type === 'resource',
        )?.resource
        if (!chunk || !('blob' in chunk)) {
          throw new Error('The computer sent no file.')
        }
        return {
          bytes: Uint8Array.from(atob(chunk.blob), (char) =>
            char.charCodeAt(0),
          ),
          file: structuredContent as AgentFile,
        }
      }
      const first = await part(0)
      async function* parts() {
        let { bytes } = first
        for (let offset = 0; bytes.length;) {
          yield bytes
          offset += bytes.length
          ;({ bytes } = await part(offset))
        }
      }
      return { ...first.file, parts: parts() }
    },
    /**
     * Sends the file `name` to `tool`, which takes it in parts, such as
     * `IMPORT_TOOL`, and answers what it says once it has them all.
     */
    write: async (
      tool: string,
      name: string,
      bytes: AsyncIterable<Uint8Array>,
      args: JsonObject = {},
    ) => {
      const copy = crypto.randomUUID()
      let offset = 0
      for await (const some of bytes) {
        for (let at = 0; at < some.length; at += FILE_CHUNK) {
          const part = some.subarray(at, at + FILE_CHUNK)
          const blob = toBase64(part)
          await call(tool, { ...args, copy, name, offset, blob, done: false })
          offset += part.length
        }
      }
      return call(tool, { ...args, copy, name, offset, blob: '', done: true })
    },
    result: (said: string, isError = false) => ({
      output: [
        {
          type: 'text' as const,
          text: shorten(`${said}\n\n${notes}`.trimEnd(), 'start'),
        },
      ],
      isError,
    }),
  }
}

/** `error` as a failed copy's reason; thrown again if the Familiar was stopped, as Pi reports that itself. */
export function reasonOf(error: unknown, context: Context) {
  if (context.abortSignal?.aborted) {
    throw error
  }
  return error instanceof Error ? error.message : String(error)
}

/** A piece at a time, as a call takes only so many arguments. */
function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 32_768) {
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768))
  }
  return btoa(text)
}
