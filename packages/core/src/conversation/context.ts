import type { Context } from '@earendil-works/chord/context'
import type { AssistantMessage, Message } from '@earendil-works/pi-ai'
import {
  estimateMessageTokens,
  estimateTextAndImageContentTokens,
  estimateTextTokens,
} from '@earendil-works/pi-ai/utils/estimate'
import {
  AssistantEntry,
  CompactionEntry,
  type Agent,
  type ContextView,
  type ConversationId,
  type DocumentReader,
  type ModelRef,
} from '@earendil-works/pi-durable'
import { CODEMODE_TOOL_NAME } from '@earendil-works/pi-durable/codemode'
import { mcpServerOf } from '../mcp/connection.ts'
import { declarationTokens } from '../tools.ts'
import type { ModelCompaction } from '../workspace/harness.ts'

/**
 * What fills a Familiar's context, in estimated tokens, derived on each
 * read: its prompt and tools as its agent resolves now, and its
 * conversation as the next request will send it. What `beforeRequest`
 * hooks add to each request alone, such as recall notes, isn't in it:
 * the newest request's measured input shows them, less what was added
 * since it was sent.
 */

/** What a part of a Familiar's context holds. */
export type ContextPart =
  | {
      kind:
        | 'system' // its prompt: persona, host and features' guidance
        | 'memory' // its memory's notes, in the prompt
        | 'tools' // core's and plugins' tools: declarations and code mode's
        | 'summary' // the compaction summary its context starts from
        | 'messages' // what people, Familiars and it said
        | 'toolResults' // what its tools returned, as text
        | 'images' // images in messages and tool results
      tokens: number
    }
  | {
      kind: 'mcp'
      server: string
      /** Offered as tools (eager), or listed for scripts (code). */
      mode: 'eager' | 'code'
      tokens: number
    }

/** How much context a model allows, and where compaction starts. */
export type ContextLimits = {
  contextWindow: number
  /** A request this large waits for compaction first. */
  limit: number
  /** Compaction starts in the background from here. */
  backgroundStart: number
  /** What stays verbatim after compacting. */
  keepRecent: number
}

/** A Familiar's context now. */
export type ContextUse = {
  /** What its chat is on; null if none is set. */
  model: ModelRef | null
  parts: ContextPart[]
  /** The parts' sum. */
  estimated: number
  /**
   * Its newest request's input as the provider counted it (input,
   * cacheRead and cacheWrite), and when it was sent; null before any.
   */
  measured: { tokens: number; at: number } | null
  /** Null for a model the catalogue doesn't know. */
  limits: ContextLimits | null
}

/** What the prompt's sections and the agent's tools take, by part. */
export async function promptParts(
  agent: Agent,
  input: { conversationId: ConversationId; read: DocumentReader },
  context: Context,
): Promise<ContextPart[]> {
  let system = 0
  let memory = 0
  let codemode = 0
  for (const section of agent.sections) {
    // Reads only the agent; the rest is what a request would pass.
    const text = await Promise.resolve(
      section.render({ ...input, agent, env: undefined, shown: {} }, context),
    ).catch(() => undefined)
    if (text === undefined) {
      continue
    }
    // As Pi wraps it in the prompt.
    const tokens = estimateTextTokens(
      section.tag === false
        ? text
        : `<${section.key}>\n${text}\n</${section.key}>`,
    )
    if (section.key === 'memory') {
      memory += tokens
    } else if (section.key === CODEMODE_TOOL_NAME) {
      codemode += tokens
    } else {
      system += tokens
    }
  }

  // Each tool's server, if an MCP server's.
  const serverOf = new Map<string, string>()
  const servers: Extract<ContextPart, { kind: 'mcp' }>[] = []
  for (const extension of agent.extensions) {
    const server = mcpServerOf(extension.name)
    if (server === undefined) {
      continue
    }
    for (const tool of extension.tools ?? []) {
      if (!serverOf.has(tool.name)) {
        serverOf.set(tool.name, server)
      }
    }
    // A code-mode server is its line in the codemode section, as Pi writes it.
    const { namespace } = extension
    servers.push(
      namespace
        ? {
            kind: 'mcp',
            server,
            mode: 'code',
            tokens: estimateTextTokens(
              `## ${namespace.name}\n${namespace.description.trim()}`,
            ),
          }
        : { kind: 'mcp', server, mode: 'eager', tokens: 0 },
    )
  }
  for (const part of servers) {
    if (part.mode === 'eager') {
      part.tokens = declarationTokens(
        agent.tools.filter((tool) => serverOf.get(tool.name) === part.server),
      )
    }
  }
  const listed = servers
    .filter(({ mode }) => mode === 'code')
    .reduce((total, { tokens }) => total + tokens, 0)
  const tools =
    declarationTokens(agent.tools.filter((tool) => !serverOf.has(tool.name))) +
    Math.max(0, codemode - listed)

  return [
    { kind: 'system', tokens: system },
    { kind: 'memory', tokens: memory },
    { kind: 'tools', tokens: tools },
    ...servers,
  ]
}

/** What the conversation's messages take, by part. */
export function conversationParts(view: ContextView): ContextPart[] {
  const parts = { summary: 0, messages: 0, toolResults: 0, images: 0 }
  // Images apart from the words around them.
  const add = (message: Message, as: keyof typeof parts) => {
    if (message.role === 'assistant' || typeof message.content === 'string') {
      parts[as] += estimateMessageTokens(message)
      return
    }
    for (const block of message.content) {
      parts[block.type === 'image' ? 'images' : as] +=
        estimateTextAndImageContentTokens([block])
    }
  }
  view.entries.forEach((entry, i) => {
    for (const message of view.contributions[i] ?? []) {
      // The prompt and tools as last sent: counted from the agent instead.
      if (message.role === 'system') {
        continue
      }
      add(
        message,
        CompactionEntry.is(entry)
          ? 'summary'
          : message.role === 'toolResult'
            ? 'toolResults'
            : 'messages',
      )
    }
  })
  return Object.entries(parts).map(([kind, tokens]) => ({
    kind: kind as keyof typeof parts,
    tokens,
  }))
}

/** The newest request's measured input, from the newest reply in `view`. */
export function measuredInput(view: ContextView): ContextUse['measured'] {
  const entry = view.entries.findLast((entry) => AssistantEntry.is(entry))
  const message = entry?.model?.[0] as AssistantMessage | undefined
  return message
    ? {
        tokens:
          message.usage.input +
          message.usage.cacheRead +
          message.usage.cacheWrite,
        at: message.timestamp,
      }
    : null
}

/** A model's limits, as `compaction` sets them for its window. */
export const limitsOf = (
  model: ModelCompaction | undefined,
): ContextLimits | null => {
  if (!model) {
    return null
  }
  const { contextWindow, compaction } = model
  const limit = contextWindow - compaction.reserveTokens
  return {
    contextWindow,
    limit,
    backgroundStart: limit - compaction.backgroundTokens,
    keepRecent: compaction.keepRecentTokens,
  }
}
