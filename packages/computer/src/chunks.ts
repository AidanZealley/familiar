import type {
  Context,
  JsonObject,
  ToolExecutionApi,
} from '@familiar-ai/core/extensions'
import type { FamiliarId } from '@familiar-ai/core'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { ComputerHost } from './host.ts'
import { shorten } from './shorten.ts'
import { partOf } from './tools.ts'

/**
 * A file copied to or from `familiar`'s computer in many calls of `tool`,
 * for the one tool result the Familiar sees. `call` throws what a failed
 * call says. `result` is the result, `said`, after anything the computer
 * said besides, such as that it just woke.
 */
export function chunks(
  host: ComputerHost,
  familiar: FamiliarId,
  tool: string,
  api: ToolExecutionApi,
  context: Context,
) {
  let notes = ''
  return {
    call: async (args: JsonObject): Promise<CallToolResult> => {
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
        notes = shorten(`${notes}${text}\n\n`, 'end')
      }
      return result
    },
    result: (said: string, isError = false) => ({
      output: [
        { type: 'text' as const, text: shorten(`${notes}${said}`, 'end') },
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
