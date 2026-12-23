import {
  AgentDoc,
  defineExtension,
  hook,
  ToolTask,
  type Extension,
  type RegistryReader,
} from '@earendil-works/pi-durable'
import { mcpExtensionName, mcpServerOfTool, mcpToolName } from './connection.ts'

/**
 * Says what's there instead when the model calls an MCP tool name that isn't
 * registered, such as one a server renamed or one turned off. Pi settles
 * such a call `tool_unavailable` with only "not available". Reads the
 * registry and the configured servers' names; writes nothing. A tool only
 * scripts call keeps Pi's message, which says how, as do scripts' own calls.
 */
export const unavailableTools = (
  registry: RegistryReader,
  servers: () => readonly string[],
) =>
  defineExtension({
    name: 'familiar.mcp',
    hooks: [
      hook(ToolTask, {
        afterTool: async (call, result, api, context) => {
          const server = mcpServerOfTool(call.name)
          if (
            !server ||
            call.parent ||
            !result.diagnostics?.some(
              (diagnostic) => diagnostic.code === 'tool_unavailable',
            )
          ) {
            return undefined
          }
          const agent = await api.snapshot(
            AgentDoc,
            api.conversationId,
            context,
          )
          const extension = registry
            .snapshot()
            .extension(mcpExtensionName(server))
          const found: Found = !servers().includes(server)
            ? 'missing'
            : Array.isArray(agent?.extensions) &&
                !agent.extensions.includes(mcpExtensionName(server))
              ? 'unused'
              : (extension ?? 'disconnected')
          // Pi tells the model what its diagnostic says, so that says it.
          const message = answer(server, call.name, found)
          if (message === undefined) {
            return undefined
          }
          return {
            ...result,
            diagnostics: result.diagnostics.map((diagnostic) =>
              diagnostic.code === 'tool_unavailable'
                ? { ...diagnostic, message }
                : diagnostic,
            ),
          }
        },
      }),
    ],
  })

/** What there is of the server a call named. */
type Found = 'missing' | 'unused' | 'disconnected' | Extension

/** What to say instead, or undefined to keep what Pi says. */
function answer(server: string, name: string, found: Found) {
  if (found === 'missing') {
    return `There's no MCP server ${server}.`
  }
  if (found === 'unused') {
    return `You don't use the ${server} MCP server.`
  }
  if (found === 'disconnected') {
    return `${server} isn't connected right now.`
  }
  const prefix = mcpToolName(server, '')
  const own = name.slice(prefix.length)
  const tools = found.tools ?? []
  const names = tools.map((tool) => tool.name.slice(prefix.length)).join(', ')
  if (!found.namespace) {
    return `${server} has no tool ${own}. Its tools: ${names || 'none'}.`
  }
  return tools.some((tool) => tool.name === name)
    ? undefined
    : `${server} has no tool ${own}. From codemode, call tools.${prefix}<name>: ${names}.`
}
