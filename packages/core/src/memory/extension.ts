import {
  defineExtension,
  GenerationTask,
  hook,
  section,
} from '@earendil-works/pi-durable'
import { familiarOf } from '../workspace/familiars.ts'
import { withoutRepeats } from './recall.ts'
import { renderSection } from './section.ts'
import { createMemoryTools } from './tools.ts'
import type { ViewOf } from './view.ts'

export type MemoryExtensionOptions = {
  viewOf: ViewOf
  /** The IANA zone dates are read and shown in. */
  timeZone: string
}

/**
 * Memory in the chat: the prompt section it always sees and the tools to
 * search and open memory. Evidence recalled for each message is delivered
 * with it (see `recallFor`), and each request leaves out what an earlier
 * recall note in it already shows.
 */
export const createMemoryExtension = (options: MemoryExtensionOptions) =>
  defineExtension({
    name: 'familiar.memory',
    tools: createMemoryTools(options.viewOf, options.timeZone),
    hooks: [
      hook(GenerationTask, {
        beforeRequest: ({ messages }) => {
          const deduped = withoutRepeats(messages)
          return deduped && { messages: deduped }
        },
      }),
    ],
    sections: [
      section('memory', async (input, context) => {
        const familiar = await familiarOf(
          input.read,
          input.conversationId,
          context,
        )
        if (familiar === undefined) {
          return undefined
        }
        const view = options.viewOf(familiar)
        await view.ready()
        return renderSection(view)
      }),
    ],
  })
