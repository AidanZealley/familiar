import {
  McpServer,
  type CallToolResult,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  annotationsOf,
  ASLEEP,
  CONTROL_TOOL,
  INFO_TOOL,
  PERSON_USED,
  PROGRESS_MS,
  type ComputerInfo,
  type ComputerTool,
} from '../tools.ts'
import type { Activity } from './activity.ts'
import type { AgentControl, CallKind } from './control.ts'
import type { Restoring } from './restore.ts'

type Handle<Args> = (args: Args, signal: AbortSignal) => Promise<CallToolResult>

/** Each of `Tools`' handler. */
export type Handlers<Tools extends Record<string, ComputerTool>> = {
  [Name in keyof Tools]: Handle<z.infer<Tools[Name]['input']>>
}

export const text = (text: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError,
})

export const png = (data: Buffer): CallToolResult => ({
  content: [
    { type: 'image', data: data.toString('base64'), mimeType: 'image/png' },
  ],
})

/** What a call gets once the agent is going to sleep: it ran nothing. */
const ASLEEP_RESULT: CallToolResult = {
  ...text("It's going to sleep, so nothing ran.", true),
  _meta: { [ASLEEP]: true },
}

/**
 * Sends progress on the call `ctx` belongs to now and every `PROGRESS_MS`,
 * until the returned function stops it. Nothing if the caller asked for none.
 */
const progress = (ctx: ServerContext, message: string) => {
  const token = ctx.mcpReq._meta?.progressToken
  if (token === undefined) {
    return () => {}
  }
  let count = 0
  const send = () =>
    void ctx.mcpReq
      .notify({
        method: 'notifications/progress',
        params: { progressToken: token, progress: ++count, message },
      })
      .catch(() => {})
  send()
  const timer = setInterval(send, PROGRESS_MS)
  return () => clearInterval(timer)
}

const WAITING = 'Waiting for the person to hand back.'

export type AgentOptions<Tools extends Record<string, ComputerTool>> = {
  tools: Tools
  handlers: Handlers<Tools>
  /** How `control` treats a tool, besides whether it only looks. */
  kindOf: (tool: string) => Omit<CallKind, 'reads'>
  /** Counts every call but a look (the info tool). */
  activity: Activity
  /** Says whether a call may run while a person takes over. */
  control: AgentControl
  /** Readies the screen for a person who has just taken over. */
  onTakeOver?: () => Promise<unknown>
  /** Finishes before the Familiar may look or act again. */
  onHandBack?: () => Promise<void>
  /** What the info tool tells of this part, besides what it's doing. */
  info: () => Promise<Partial<ComputerInfo>>
  /** Calls wait for it to finish, and the first to run carries its note. */
  restored?: Restoring
}

/**
 * An agent's MCP server, one per connection: its part's `tools` for the
 * Familiar, and the host's hidden ones for taking over and looking.
 */
export function agentServer<Tools extends Record<string, ComputerTool>>({
  tools,
  handlers,
  kindOf,
  activity,
  control,
  onTakeOver,
  onHandBack,
  info,
  restored,
}: AgentOptions<Tools>) {
  const server = new McpServer({ name: 'familiar-computer', version: '1.0.0' })
  for (const [name, tool] of Object.entries(tools)) {
    const handle = handlers[name] as Handle<unknown>
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: annotationsOf(tool),
      },
      async (args, ctx) => {
        const result = await activity.run(
          name,
          args,
          async (call): Promise<CallToolResult> => {
            const { signal } = ctx.mcpReq
            let stopWaiting = () => {}
            try {
              // A computer made again finishes restoring first, so the call
              // finds what it had. Not under `control`, so a person taking
              // over doesn't wait for it.
              await restored?.done
              const outcome = await control.run(
                call,
                { reads: tool.reads === true, ...kindOf(name) },
                signal,
                () => (stopWaiting = progress(ctx, WAITING)),
                // Its own failure is its result, so a note still goes with it,
                // as does what restoring put back, for the first to run.
                async (): Promise<CallToolResult> => {
                  const note = restored?.takeNote()
                  const result = await handle(args, signal).catch(
                    (error: unknown) =>
                      text(
                        error instanceof Error ? error.message : String(error),
                        true,
                      ),
                  )
                  return note
                    ? {
                        ...result,
                        content: [
                          { type: 'text', text: note },
                          ...result.content,
                        ],
                      }
                    : result
                },
              )
              if (!outcome.ran) {
                return {
                  ...text(outcome.note, true),
                  _meta: { [PERSON_USED]: true },
                }
              }
              const { value: result, note } = outcome
              return note
                ? {
                    ...result,
                    _meta: { ...result._meta, [PERSON_USED]: true },
                    content: [{ type: 'text', text: note }, ...result.content],
                  }
                : result
            } catch (error) {
              return text(
                error instanceof Error ? error.message : String(error),
                true,
              )
            } finally {
              stopWaiting()
            }
          },
        )
        return result ?? ASLEEP_RESULT
      },
    )
  }
  server.registerTool(
    CONTROL_TOOL,
    {
      description:
        'For the host, never a model: a person has control of the computer until this call is cancelled.',
      inputSchema: z.object({}),
    },
    async (_args, ctx) =>
      (await activity.run(
        CONTROL_TOOL,
        {},
        async () => {
          let stop = () => {}
          try {
            const refused = await control.hold(
              ctx.mcpReq.signal,
              () => {
                stop = progress(ctx, 'The person has control.')
                // They have it either way, so its failure isn't theirs to see.
                void onTakeOver?.().catch((error: unknown) =>
                  console.error(error),
                )
              },
              onHandBack,
            )
            return refused ? text(refused, true) : text('Handed back.')
          } finally {
            stop()
          }
        },
        { unlisted: true },
      )) ?? ASLEEP_RESULT,
  )
  server.registerTool(
    INFO_TOOL,
    {
      description:
        "For the host, never a model: what it's doing and more, as JSON.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { doing, lastUsed } = activity.now()
      const told: ComputerInfo = {
        lastUsed,
        control: control.current(),
        doing: doing?.map((call) =>
          control.waits(call) ? { ...call, waiting: true as const } : call,
        ),
        ...(await info()),
      }
      return text(JSON.stringify(told))
    },
  )
  return server
}
