import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineDoc,
  type Harness,
  type JsonObject,
  type RegistrySnapshot,
  type ToolExecutionResult,
  type Tx,
} from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import type { McpInvocation } from '../mcp/connection.ts'
import { canonical } from '../monitors/conditions.ts'
import {
  NOTICE_KIND,
  TOOL_RUN_KIND,
  type NoticeData,
  type RunOrigin,
  type ToolRunData,
} from '../rooms/log.ts'
import { closedTo, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import type { FamiliarCapabilities } from '../workspace/capabilities.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import {
  argsProblem,
  connectionToolsOf,
  failureOf,
  imagesOf,
  textOf,
  type ConnectionTool,
} from './tools.ts'

export { argsProblem, type ConnectionTool } from './tools.ts'

export const canRead = (tool: ConnectionTool) =>
  tool.annotations?.readOnlyHint === true && !tool.askBeforeRunning

/**
 * What became of a person's run. `ask`: the owner wants this tool approved
 * first, so nothing ran; run it again with `approved` once the person has
 * seen it. `unavailable`: the Familiar can't run it from here now (not in
 * the room, the tool or its connection is gone or off, or the args no
 * longer fit), so nothing ran. `running`: this request's run is still under
 * way. `unknown`: the workspace stopped while this request's run was under
 * way, so whether it worked isn't known. `message` is the tool's own text.
 * A request ID that already ran answers with what it came to, and never
 * calls the tool again.
 */
export type ToolRun =
  | { outcome: 'done' }
  | { outcome: 'failed'; message?: string }
  | { outcome: 'unknown' }
  | { outcome: 'running' }
  | { outcome: 'ask' }
  | { outcome: 'unavailable' }

/** What a read returned: the tool's text, or why nothing ran or it failed. */
export type ToolRead =
  | {
      outcome: 'read'
      text: string
      /** Its images, as the tool sent them, if any. */
      images?: { data: string; mimeType: string }[]
    }
  | { outcome: 'failed'; message?: string }
  /** Not runnable now, not read-only, or set to ask first. */
  | { outcome: 'unavailable' }

/** A call of one of `familiar`'s tools. */
export type ToolCallRequest = {
  familiar: FamiliarId
  tool: string
  args: JsonObject
}

/** A tool a person runs for `familiar` in `room`. */
export type ToolRunRequest = ToolCallRequest & {
  room: RoomId
  /** Who ran it, from the host, never a request body. */
  author: Author
  approved?: boolean
  /** Unique per run: the tool is called once for it, however often it's sent. */
  requestId: string
  /**
   * Where the person ran it from, recorded with the run. A notice must be in
   * `room`, from `familiar`, with this tool and these args at `action`, or
   * nothing runs (`unavailable`). A card's ID is only recorded: its controls
   * can run whatever the Familiar can, checked as any run is.
   */
  from?: RunOrigin
}

/**
 * Running a Familiar's connection tools with no model: a person's run from
 * a button, or a read of a read-only tool. Each runs outside Pi (no task,
 * no replay), checked against what the Familiar has at that moment.
 */
export type ToolRunsApi = {
  /**
   * Runs `tool` once per request ID and records it in the room. A tool the
   * owner wants approved answers `ask` until `approved` says the person saw
   * this call.
   */
  run(request: ToolRunRequest): Promise<ToolRun>
  /**
   * Runs a read-only tool (`readOnlyHint: true`, not set to ask) for
   * `familiar` and returns its text. Never asks, never recorded.
   */
  read(request: ToolCallRequest): Promise<ToolRead>
  /** `familiar`'s connection tools as it has them now. */
  list(familiar: FamiliarId): Promise<ConnectionTool[]>
}

/**
 * Runs claimed but not yet recorded in their rooms, by request ID: written
 * only here. A request ID is in this or its room's log, never both, and the
 * tool is called only for the claim that put it here.
 */
const InFlight = defineDoc<{
  runs: Record<string, { room: RoomId; run: ToolRunData }>
}>({
  kind: 'familiar.tool-runs.in-flight',
  version: 1,
  scope: 'session',
  initial: () => ({ runs: {} }),
  checkpointWhen: () => true,
})

/** Tool runs for every Familiar; every check reads the tools' owners now. */
export function createToolRuns(
  harness: Harness,
  options: {
    registry: () => RegistrySnapshot
    capabilities: (familiar: FamiliarId) => Promise<FamiliarCapabilities>
    /** Calls an MCP tool directly, once. */
    invoke(
      input: McpInvocation & { server: string },
    ): Promise<ToolExecutionResult>
    /** Records a run in its room, in the commit `tx`; once per request ID. */
    record(tx: Tx, room: RoomId, data: ToolRunData): Promise<unknown>
    now: () => number
  },
): ToolRunsApi & {
  /**
   * Records every run a stopped workspace left under way as `unknown`:
   * call once on open, before any run starts.
   */
  recover(): Promise<void>
} {
  const tools = connectionToolsOf(harness, options)

  /** `tool` for `familiar`, if it can run now with `args`. */
  const runnable = async ({ familiar, tool, args }: ToolCallRequest) => {
    const found = await tools.resolve(familiar, tool)
    return found && !argsProblem(found, args) ? found : undefined
  }

  /** Whether `familiar` is in `room` and the room takes new entries. */
  const inRoom = async (tx: Tx, room: RoomId, familiar: FamiliarId) => {
    const record = (await tx.doc(Rooms)).rooms[room]
    return (
      !!record &&
      membersOf(record).includes(familiar) &&
      !(await closedTo(tx, record))
    )
  }

  const invoke = (
    found: NonNullable<Awaited<ReturnType<typeof runnable>>>,
    { familiar, tool, args }: ToolCallRequest,
    callId: string,
  ) =>
    options.invoke({
      server: found.server,
      name: found.own,
      tool,
      args,
      conversation: familiar,
      callId,
    })

  /** Whether the notice `from` names offers `call` as that action, in `room`. */
  const offers = async (
    tx: Tx,
    room: RoomId,
    { notice, action }: Extract<RunOrigin, { notice: unknown }>,
    call: ToolCallRequest,
  ) => {
    const entry = await tx.entry(notice)
    if (entry?.conversationId !== room || entry.kind !== NOTICE_KIND) {
      return false
    }
    const data = entry.data as unknown as NoticeData
    const offered = Number.isSafeInteger(action)
      ? data.actions[action]
      : undefined
    return (
      data.familiar === call.familiar &&
      offered?.tool === call.tool &&
      canonical(offered.args) === canonical(call.args)
    )
  }

  /** Moves a claimed run into its room's log as `data`. */
  const settle = (room: RoomId, data: ToolRunData) =>
    harness.commit(async (tx) => {
      const { runs } = await tx.doc(InFlight)
      await options.record(tx, room, data)
      delete runs[data.requestId]
    }, BACKGROUND_CONTEXT)

  return {
    list: tools.list,
    recover: async () => {
      const runs =
        (await harness.snapshot(InFlight, BACKGROUND_CONTEXT))?.runs ?? {}
      for (const { room, run } of Object.values(runs)) {
        await settle(room, { ...run, outcome: 'unknown' })
      }
    },
    run: async ({ author, approved, requestId, room, from, ...call }) => {
      const found = await runnable(call)
      // Claims the request ID, or finds what it already came to.
      const claim = await harness.commit(
        async (tx): Promise<ToolRun | { claimed: ToolRunData }> => {
          const recorded = await tx.submissionByRequest(room, requestId)
          const entry = recorded?.entry && (await tx.entry(recorded.entry))
          if (entry?.kind !== undefined && entry.kind !== TOOL_RUN_KIND) {
            // The request ID is a message's, not a run's.
            return { outcome: 'unavailable' }
          }
          if (entry) {
            const { outcome, message } = entry.data as unknown as ToolRunData
            return { outcome, ...(message !== undefined && { message }) }
          }
          const { runs } = await tx.doc(InFlight)
          if (runs[requestId]) {
            return { outcome: 'running' }
          }
          if (!found || !(await inRoom(tx, room, call.familiar))) {
            return { outcome: 'unavailable' }
          }
          if (
            from &&
            'notice' in from &&
            !(await offers(tx, room, from, call))
          ) {
            return { outcome: 'unavailable' }
          }
          if (found.askBeforeRunning && !approved) {
            return { outcome: 'ask' }
          }
          // Settled once the tool answers; `unknown` if it never does.
          const run: ToolRunData = {
            ...call,
            ...(from && { from }),
            author,
            outcome: 'unknown',
            at: options.now(),
            requestId,
          }
          runs[requestId] = { room, run }
          return { claimed: run }
        },
        BACKGROUND_CONTEXT,
      )
      if (!('claimed' in claim) || !found) {
        return claim as ToolRun
      }
      let failure: { message?: string } | undefined
      try {
        failure = failureOf(await invoke(found, call, `person:${requestId}`))
      } catch (error) {
        failure = { ...(error instanceof Error && { message: error.message }) }
      }
      await settle(room, {
        ...claim.claimed,
        outcome: failure ? 'failed' : 'done',
        ...(failure?.message !== undefined && { message: failure.message }),
        at: options.now(),
      })
      return failure ? { outcome: 'failed', ...failure } : { outcome: 'done' }
    },
    read: async (request) => {
      const found = await runnable(request)
      if (!found || !canRead(found)) {
        return { outcome: 'unavailable' }
      }
      try {
        const result = await invoke(
          found,
          request,
          `read:${crypto.randomUUID()}`,
        )
        const failure = failureOf(result)
        const images = imagesOf(result)
        return failure
          ? { outcome: 'failed', ...failure }
          : {
              outcome: 'read',
              text: textOf(result),
              ...(images.length > 0 && { images }),
            }
      } catch (error) {
        return {
          outcome: 'failed',
          ...(error instanceof Error && { message: error.message }),
        }
      }
    },
  }
}
