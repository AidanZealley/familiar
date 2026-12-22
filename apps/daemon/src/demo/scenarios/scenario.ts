import type {
  AssistantMessage,
  TranscriptContext,
} from '@familiar-ai/core/models'

/** A scripted model response and any replies to the tools it calls. */
export type Scenario = {
  /** The first response, to the request that asked for the scenario. */
  start(
    context: TranscriptContext,
  ): AssistantMessage | Promise<AssistantMessage>
  replies?: Record<
    string,
    (
      output: string,
      context: TranscriptContext,
    ) => AssistantMessage | Promise<AssistantMessage>
  >
}

/** The demo's own time zone, so its sample dates and reminders don't depend on the machine's. */
export const DEMO_TIME_ZONE = 'Europe/London'

/** The text of a message's content, ignoring anything that isn't text. */
export const textOf = (content: string | readonly object[] | undefined) =>
  typeof content === 'string'
    ? content
    : (content ?? [])
        .map((part) => ('text' in part ? String(part.text) : ''))
        .join('')

/** What the person last said. */
export const lastMessage = ({ messages }: TranscriptContext) => {
  const from = '[Message from '
  const message = messages.findLast(
    (message) =>
      message.role === 'user' && textOf(message.content).includes(from),
  )
  // Notes, such as recall's, can come with it.
  return textOf(message?.content).split(from).at(-1)!
}

/** The tools a request offers, as its system messages add and remove them. */
export const offeredTools = (context: TranscriptContext) => {
  const tools = new Set<string>()
  for (const message of context.messages) {
    if (message.role === 'system') {
      message.toolsAdded?.forEach((tool) => tools.add(tool.name))
      message.toolsRemoved?.forEach((tool) => tools.delete(tool.name))
    }
  }
  return [...tools]
}
