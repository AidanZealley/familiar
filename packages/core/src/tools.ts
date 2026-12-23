import type { Context, ContextKey } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import { withContextValue } from '@earendil-works/chord/context'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'

import {
  LiveDoc,
  type EntryId,
  type EntryRecord,
  type TaskId,
  type ToolExecutionResult,
  type ToolExecutionApi,
  type ToolRegistration,
  type ToolTaskInput,
  type Tx,
} from '@earendil-works/pi-durable'
import type { PluginFetch, ToolAnnotations } from './connections/index.ts'
import type { LiveOffer, LiveSource, LiveUpdate } from './live/index.ts'
import type { ConnectionTool } from './tool-runs/tools.ts'
import { withAttached, type FileRef, type FilesApi } from './files/index.ts'
import {
  HANDOFF_KIND,
  JOB_INPUT_KIND,
  JOB_KIND,
  MESSAGE_KIND,
  RELAY_KIND,
  SCHEDULED_KIND,
  type Author,
  type InRoom,
  type ScheduledData,
} from './conversation/message.ts'
import type { Form, FormContent } from './questions/form.ts'
import type { Notification } from './notify.ts'
import { placedInput } from './pi/entries.ts'
import { REPLY_KIND } from './rooms/log.ts'
import { familiarFor, type FamiliarId } from './workspace/familiars.ts'

/**
 * Familiar's tools are plain Pi tools. What Familiar adds reaches each call
 * through Pi's context, where `familiar(context)` reads it.
 */

/**
 * A plain Pi tool that can declare destructive actions. Familiar asks
 * before those plugin tools run by default.
 */
export type FamiliarTool<
  TParameters extends object = object,
  TDetails extends JsonValue = JsonValue,
> = ToolRegistration<TParameters, TDetails> & {
  readonly annotations?: ToolAnnotations
  /**
   * Whether it acts on something only one hand can hold at a time, such as
   * the Familiar's computer. A background job has it to itself: its chat's
   * calls are refused until the job ends.
   */
  readonly exclusive?: boolean
}

/** A tool, typed from its parameters. */
export function defineTool<
  TParameters extends object,
  TDetails extends JsonValue = JsonValue,
>(
  tool: FamiliarTool<TParameters, TDetails>,
): FamiliarTool<TParameters, TDetails> {
  return tool
}

/**
 * Estimated tokens `tools` cost a request that offers them: their
 * declarations as sent, by Pi's estimate.
 */
export const declarationTokens = (
  tools: readonly Pick<
    ToolRegistration,
    'name' | 'description' | 'parameters'
  >[],
) =>
  tools.reduce(
    (total, { name, description, parameters }) =>
      total +
      estimateTextTokens(JSON.stringify({ name, description, parameters })),
    0,
  )

export type ToolDetails = JsonValue
export type ToolContext = Context
export type ToolResult<TDetails extends JsonValue = JsonValue> =
  ToolExecutionResult<TDetails>

/** What Familiar gives each tool call. */
export type ToolServices = {
  /** The owner's IANA time zone. Write times with `localMinute`. */
  timeZone: string
  notify(notification: Notification): Promise<void>
  /** The host's network access. On Node it refuses private addresses. */
  fetch: PluginFetch
  /**
   * `fetch`, with the named secret attached, only if the request matches what
   * the plugin declared for it; otherwise throws without sending. The tool
   * never sees the value. Throws a message the model reads as "not
   * connected" when it isn't set. Redirects come back unfollowed.
   */
  authorizedFetch(
    secret: string,
    input: string | URL,
    init?: RequestInit,
  ): Promise<Response>
  /**
   * The person this call runs for: the author of the message that started
   * it, or the creator of a scheduled run, followed back through any
   * chain of Familiar replies. It is read from storage, and is undefined
   * for work such as memory filing. Tools can use it to check permissions.
   */
  author(): Promise<Author | undefined>
  /**
   * The Familiar making this call, read from storage, never from the tool's
   * arguments. Throws in a conversation no Familiar owns.
   */
  familiarId(): Promise<FamiliarId>
  /**
   * The MCP connection tools this call's Familiar can run now, with their
   * schemas, annotations and whether the owner wants them approved first:
   * what a plugin checks a model's choice of tools against.
   */
  connectionTools(): Promise<ConnectionTool[]>
  /**
   * What this call's Familiar can follow while a person watches, for a tool
   * that writes something live, such as a card.
   */
  live: {
    /** Its resources and webhooks. Its read-only connection tools count too. */
    offered(): Promise<LiveOffer>
    /** `source`'s value now, or why it's unknown, checked as a watch is. */
    read(source: LiveSource): Promise<LiveUpdate>
  }
  /**
   * Keeps a file and attaches it to the Familiar's reply, for the person to
   * download, once this call succeeds. The reply is posted when the run
   * ends; one that's stopped, fails or stays quiet shows no files. Rejects
   * with a FileError for a file that's refused, or `unavailable` when the
   * host keeps none. The call must then return, not park, and its
   * `details`, if any, must be an object.
   */
  attachFile(name: string, bytes: AsyncIterable<Uint8Array>): Promise<FileRef>
  /**
   * Asks the person for values only this plugin tool gets, such as a
   * password or an API key, in a form in the chat, and waits. The values
   * come back here and are never stored. Throws for core's tools.
   */
  askPrivately(request: {
    message: string
    form: Form
  }): Promise<
    | { action: 'accept'; values: FormContent }
    | { action: 'decline' | 'moved-on' }
  >
}

// A global symbol, so a plugin's own copy of core finds the same services.
const servicesKey: ContextKey<ToolServices> = {
  token: Symbol.for('familiar.toolServices'),
}

/** The services for the call `context` belongs to. */
export function familiar(context: Context): ToolServices {
  const services = context.value(servicesKey)
  if (!services) {
    throw new Error('This tool needs a Familiar to run it.')
  }
  return services
}

/** `tool`, given `services`, with its call's author and Familiar, whenever it runs. */
export function withServices<P extends object, D extends JsonValue>(
  tool: ToolRegistration<P, D>,
  services: (
    tool: FamiliarTool<P, D>,
    api: ToolExecutionApi,
    context: Context,
  ) => Omit<ToolServices, 'author' | 'familiarId' | 'attachFile'>,
  files: Pick<FilesApi, 'upload'>,
): ToolRegistration<P, D> {
  return {
    ...tool,
    execute: async (args, api, context) => {
      const attached: FileRef[] = []
      const result = await tool.execute(
        args,
        api,
        withContextValue(
          servicesKey,
          {
            ...services(tool, api, context),
            author: () =>
              api.commit((tx) => toolAuthor(tx, api.taskId), context),
            familiarId: () =>
              api.commit((tx) => familiarFor(tx, api.conversationId), context),
            attachFile: async (name, bytes) => {
              const file = await files.upload(name, bytes)
              attached.push(file)
              return file
            },
          },
          context,
        ),
      )
      // A park has a `kind`, and no details.
      return attached.length && !result.kind && !result.isError
        ? { ...result, details: withAttached(result.details, attached) as D }
        : result
    },
  }
}

/**
 * The person a tool call runs for, resolved through its persisted call
 * ancestry, never from its arguments: a message's author, or the creator of
 * a scheduled run, or whoever started a chain of Familiars' replies or
 * asked for a background job. Undefined for any other input, such as memory filing.
 */
export async function toolAuthor(
  tx: Tx,
  taskId: TaskId,
): Promise<Author | undefined> {
  const input = await callInput(tx, taskId)
  // Another Familiar's reply, or an old handoff, acts for whoever started
  // its chain, as that Familiar did: found from the room's record, never
  // from a model.
  if (input?.kind === RELAY_KIND || input?.kind === HANDOFF_KIND) {
    return startedBy(tx, (input.data as InRoom).entry)
  }
  return input?.kind === MESSAGE_KIND ||
    input?.kind === JOB_KIND ||
    input?.kind === JOB_INPUT_KIND
    ? (input.data as { author: Author }).author
    : input?.kind === SCHEDULED_KIND
      ? (input.data as ScheduledData).creator
      : undefined
}

/**
 * The person behind a room entry: a message's author, or a reminder's
 * creator, or who asked for a job, following the reply chain back to its source.
 */
async function startedBy(
  tx: Tx,
  entry: EntryId | undefined,
): Promise<Author | undefined> {
  const record = entry === undefined ? undefined : await tx.entry(entry)
  switch (record?.kind) {
    case MESSAGE_KIND:
    case JOB_KIND:
      return (record.data as { author: Author }).author
    case SCHEDULED_KIND:
      return (record.data as ScheduledData).creator
    case REPLY_KIND:
    case HANDOFF_KIND:
      // Each's cause is the room entry the Familiar's run answered.
      return startedBy(tx, (record.data as { cause: EntryId }).cause)
    default:
      return undefined
  }
}

/**
 * The input a tool call's run answers: a person's message, a scheduled
 * prompt, another Familiar's reply or a job's report, whose data says who
 * it's for and which room it came from (`InRoom`); what a background job was
 * told, which has no room; or any other input, such as memory filing's.
 * Nested calls follow their parent. Read from the chat's live run, so call
 * it while the tool runs.
 */
export async function callInput(
  tx: Tx,
  taskId: TaskId,
): Promise<EntryRecord | undefined> {
  const task = await tx.task(taskId)
  if (!task || task.kind !== 'pi.tool') {
    return undefined
  }
  const input = task.input as ToolTaskInput
  if (input.kind === 'nested') {
    return callInput(tx, input.parent)
  }
  const { run } = await tx.doc(LiveDoc, task.conversationId)
  // Rooms deliver one input per run (see rooms/turn.ts).
  const id = run?.inputs[0]
  return id === undefined ? undefined : placedInput(tx, id)
}
