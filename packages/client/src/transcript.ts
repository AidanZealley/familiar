import type {
  AssistantMessage,
  Message,
  ToolCall as ModelToolCall,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai'
import type {
  TranscriptView,
  EntryRecord,
  NestedToolSlot,
  ToolSlot,
} from '@earendil-works/pi-durable'
import type {
  CODEMODE_TOOL_NAME as PiCodemodeToolName,
  CodemodeToolDetails,
} from '@earendil-works/pi-durable/codemode'
import type {
  Author,
  ForwardedBy,
  HANDOFF_KIND as CoreHandoffKind,
  TOOL_RUN_KIND as CoreToolRunKind,
  ToolRunData,
  HandoffData,
  JOB_KIND as CoreJobKind,
  JobData,
  MESSAGE_KIND as CoreMessageKind,
  FileRef,
  ImageRef,
  Mention,
  NOTE_KIND as CoreNoteKind,
  NoteData,
  NOTICE_KIND as CoreNoticeKind,
  NoticeData,
  REPEATS_KIND as CoreRepeatsKind,
  RepeatsData,
  WATCHING_KIND as CoreWatchingKind,
  WatchingData,
  Question,
  REPLY_KIND as CoreReplyKind,
  ReplyData,
  RoomActivity,
  RoomMessageData,
  RoomScheduledData,
  SCHEDULED_KIND as CoreScheduledKind,
} from '@familiar-ai/core/http'

// Core's entry kinds, typed against it without loading its runtime.
export const MESSAGE_KIND: typeof CoreMessageKind = 'familiar.message'
export const REPLY_KIND: typeof CoreReplyKind = 'familiar.reply'
const SCHEDULED_KIND: typeof CoreScheduledKind = 'familiar.scheduled'
export const HANDOFF_KIND: typeof CoreHandoffKind = 'familiar.handoff'
export const NOTE_KIND: typeof CoreNoteKind = 'familiar.note'
export const JOB_KIND: typeof CoreJobKind = 'familiar.job'
export const TOOL_RUN_KIND: typeof CoreToolRunKind = 'familiar.tool-run'
export const NOTICE_KIND: typeof CoreNoticeKind = 'familiar.notice'
const REPEATS_KIND: typeof CoreRepeatsKind = 'familiar.repeats'
const WATCHING_KIND: typeof CoreWatchingKind = 'familiar.watching'

// Pi's code mode tool, typed against it without loading its runtime.
const CODEMODE_TOOL_NAME: typeof PiCodemodeToolName = 'codemode'

export type ToolCall = {
  id: string
  name: string
  /** What it was called with; empty for one still running in an unfinished reply. */
  arguments: ModelToolCall['arguments']
  status: 'running' | 'done' | 'error'
  output: string
  /** Persisted tool data. Hosts narrow it before rendering. */
  details?: unknown
  /**
   * The tool calls it made, such as a `codemode` script's, in order: live
   * while it runs, then from its result.
   */
  calls?: NestedCall[]
}

/** A call another tool made while it ran. `error` is its error text, cut short. */
export type NestedCall = {
  id: string
  name: string
  status: 'running' | 'done' | 'error' | 'cancelled'
  error?: string
}

export type TranscriptGap = Extract<
  TranscriptView['items'][number],
  { kind: 'gap' }
>

/**
 * An image a message carries, or `unavailable` for one stored inline in the
 * message before images were stored apart, which is no longer shown.
 */
export type TranscriptImage = ImageRef | { unavailable: true }

/** Item IDs are unique across the transcript and stable across updates: use them as keys. */
export type TranscriptItem =
  | { type: 'gap'; id: string; gap: TranscriptGap }
  | {
      type: 'message'
      id: string
      author: Author
      /** Empty when it's images or files alone. */
      text: string
      /** Its images, in order. */
      images?: TranscriptImage[]
      /** Its files, in order, which the host may no longer keep. */
      files?: FileRef[]
      /** When it was posted, in ms since the epoch. */
      at: number
      /** Whom it addresses, by span of the text. */
      mentions?: Mention[]
      /** The Familiar that passed it on here from its own DM, if one did. */
      forwardedBy?: ForwardedBy
    }
  | {
      type: 'reply'
      id: string
      /** The Familiar replying. */
      familiar: number
      /** Its name when it replied, if recorded. */
      name?: string
      text: string
      mentions?: Mention[]
      thinking: string
      toolCalls: ToolCall[]
      /** The images its tools showed the person: on a reply's last item. */
      images?: ImageRef[]
      /** The files it gave the person, also on its last item. */
      files?: FileRef[]
      /** When it was written, in ms since the epoch. */
      at?: number
      /** Someone stopped it before it finished. */
      stopped: boolean
      /**
       * It chose to say nothing, with `stay_quiet`: shown only as that tool
       * call, so a client may leave it out.
       */
      quiet?: true
      /** Why it failed, or the model's error. */
      error?: string
      /**
       * A failed reply's entry ID, which a room's `retry` tries again: on
       * its last item only, while it's its Familiar's newest reply to what
       * it answered and no turn for that is under way.
       */
      retry?: number
    }
  /** A Familiar asking another in the room to take a turn. A reply follows it. */
  | {
      type: 'handoff'
      id: string
      /** The Familiars asking and asked. */
      from: number
      to: number
      note: string
      /** When it was posted, in ms since the epoch. */
      at: number
    }
  /** A host's note: context for the room's Familiars, which no one replies to. */
  | {
      type: 'note'
      id: string
      text: string
      /** When it was posted, in ms since the epoch. */
      at: number
    }
  /** A tool a person ran for a Familiar, with no model. */
  | ({ type: 'tool-run'; id: string } & Omit<ToolRunData, 'requestId'>)
  /** What a Familiar's monitor tells people, which no one replies to. */
  | ({
      type: 'notice'
      id: string
      /** Its entry ID, which a run of one of its actions names in `from`. */
      entry: number
      /** How its actions' runs came out, by the action's index. */
      runs: NoticeRuns
      /** How many times it happened in quick succession, when more than once. */
      count?: number
    } & NoticeData)
  /**
   * That a background job ended, with what it wrote for its Familiar, which
   * then tells people in a reply. A client may fold the text away.
   */
  | ({
      type: 'job'
      id: string
      /** Why a failed one broke off, in words. */
      error?: string
    } & Omit<JobData, 'failure'>)
  /** That a Familiar set up a monitor nobody asked for. */
  | ({ type: 'watching'; id: string } & WatchingData)
  /**
   * A schedule's prompt that came due, once a reply follows it: one whose
   * run stayed quiet, or is still under way, isn't shown.
   */
  | {
      type: 'scheduled'
      id: string
      /** The Familiar whose schedule it is. */
      familiar: number
      prompt: string
      creator?: Author
      /** The time it was scheduled for, in ms since the epoch. */
      due: number
    }

/**
 * A notice's actions that have been run, by index: a run that worked if
 * there is one, else the newest.
 */
export type NoticeRuns = Partial<
  Record<number, Pick<ToolRunData, 'outcome' | 'message'>>
>

/** A model request that failed and is tried again `at`, in ms since the epoch. */
export type Retrying = { at: number; error: string }

export type ReplyingFamiliar = {
  familiar: number
  text?: string
  /** Pending tool approvals and server questions, oldest first. */
  questions?: Question[]
  retrying?: Retrying
  /** Current tool activity, for clients that handle tool-specific actions. */
  tools?: ToolCall[]
}

export type Transcript = {
  items: TranscriptItem[]
  replying: ReplyingFamiliar[]
  /** A Familiar has a turn in progress here. */
  busy: boolean
  /** Entries exist before the first item, Pi's `earlier` marker. */
  earlier: boolean
}

/**
 * What a chat UI shows for a room: its assembled log and live activity.
 * Pi's TranscriptView supplies loaded history and missing ranges.
 */
export function toRoomTranscript(
  view: TranscriptView,
  turns: RoomActivity = {},
  acknowledgment?: (familiar: number) => string | undefined,
): Transcript {
  const rows = view.items
  const entries = rows.flatMap((row) =>
    row.kind === 'entry' ? [row.entry] : [],
  )
  const retryable = retryableIn(entries, turns)
  const answered = new Set(
    entries
      .filter((entry) => entry.kind === REPLY_KIND)
      .map((entry) => (entry.data as unknown as ReplyData).cause),
  )
  const notices = noticeUpdates(entries)
  const replying: ReplyingFamiliar[] = []
  for (const turn of Object.values(turns)) {
    if (turn.status !== 'running') {
      continue
    }
    const retrying = turn.generation?.retry
    const message = turn.generation?.message
    const text = [
      turn.round > 0 && acknowledgment?.(turn.familiar),
      assistantText(message),
    ]
      .filter(Boolean)
      .join('\n\n')
    const tools = liveTools(message, turn.tools, turn.nestedTools)
    replying.push({
      familiar: turn.familiar,
      ...(text && { text }),
      ...(turn.questions?.length && { questions: turn.questions }),
      ...(retrying && { retrying }),
      ...(tools.length && { tools }),
    })
  }
  const items: TranscriptItem[] = []
  for (const row of rows) {
    if (row.kind === 'entry') {
      if (row.entry.kind === SCHEDULED_KIND && !answered.has(row.entry.id)) {
        continue
      }
      items.push(...toItems(row.entry, retryable.has(row.entry.id), notices))
    } else if (row.kind === 'gap') {
      items.push({
        type: 'gap',
        id: `gap:${row.after}:${row.upTo}`,
        gap: row,
      })
    }
  }
  return {
    items,
    replying,
    busy: Object.keys(turns).length > 0,
    earlier: rows[0]?.kind === 'earlier',
  }
}

/**
 * The failed replies a person can try again: each Familiar's newest reply
 * to an entry, if it failed and no turn for that entry is under way.
 */
function retryableIn(entries: readonly EntryRecord[], turns: RoomActivity) {
  const newest = new Map<string, EntryRecord>()
  for (const entry of entries) {
    if (entry.kind === REPLY_KIND) {
      const { familiar, cause } = entry.data as unknown as ReplyData
      newest.set(`${familiar}:${cause}`, entry)
    }
  }
  for (const { familiar, cause } of Object.values(turns)) {
    newest.delete(`${familiar}:${cause}`)
  }
  return new Set(
    [...newest.values()]
      .filter(
        (entry) => (entry.data as unknown as ReplyData).outcome === 'failed',
      )
      .map((entry) => entry.id),
  )
}

/** Runs reference the notice entry. Repeat counts reference its occurrence. */
function noticeUpdates(entries: readonly EntryRecord[]) {
  const byNotice = new Map<number, NoticeRuns>()
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind === REPEATS_KIND) {
      const { occurrence, count } = entry.data as unknown as RepeatsData
      counts.set(occurrence, count)
      continue
    }
    if (entry.kind !== TOOL_RUN_KIND) {
      continue
    }
    const { from, outcome, message } = entry.data as unknown as ToolRunData
    if (!from || 'card' in from) {
      continue
    }
    const runs = byNotice.get(from.notice) ?? {}
    byNotice.set(from.notice, runs)
    if (runs[from.action]?.outcome !== 'done') {
      runs[from.action] = { outcome, ...(message && { message }) }
    }
  }
  return { byNotice, counts }
}

function toItems(
  entry: EntryRecord,
  retryable: boolean,
  notices: ReturnType<typeof noticeUpdates>,
): TranscriptItem[] {
  const id = `entry:${entry.id}`
  switch (entry.kind) {
    case MESSAGE_KIND: {
      const { author, text, images, files, at, mentions, forwardedBy } =
        entry.data as unknown as RoomMessageData
      return [
        {
          type: 'message',
          id,
          author,
          text,
          ...(images?.length && {
            images: images.map((image) =>
              image.id ? image : { unavailable: true as const },
            ),
          }),
          ...(files?.length && { files }),
          at,
          ...(mentions && { mentions }),
          ...(forwardedBy && { forwardedBy }),
        },
      ]
    }
    case SCHEDULED_KIND: {
      const { familiar, prompt, due, creator } =
        entry.data as unknown as RoomScheduledData
      return [
        {
          type: 'scheduled',
          id,
          familiar,
          prompt,
          due,
          ...(creator && { creator }),
        },
      ]
    }
    case HANDOFF_KIND: {
      const { from, to, note, at } = entry.data as unknown as HandoffData
      return [{ type: 'handoff', id, from, to, note, at }]
    }
    case NOTE_KIND: {
      const { text, at } = entry.data as unknown as NoteData
      return [{ type: 'note', id, text, at }]
    }
    case TOOL_RUN_KIND: {
      const { requestId: _, ...run } = entry.data as unknown as ToolRunData
      // Its card shows what came of it.
      if (run.from && 'card' in run.from) {
        return []
      }
      return [{ type: 'tool-run', id, ...run }]
    }
    case NOTICE_KIND: {
      const notice = entry.data as unknown as NoticeData
      const count = notice.occurrence && notices.counts.get(notice.occurrence)
      return [
        {
          ...notice,
          type: 'notice',
          id,
          entry: entry.id,
          runs: notices.byNotice.get(entry.id) ?? {},
          ...(count && { count }),
        },
      ]
    }
    case JOB_KIND: {
      const { failure, ...job } = entry.data as unknown as JobData
      return [
        {
          type: 'job',
          id,
          ...job,
          ...(failure && { error: failureText(failure) }),
        },
      ]
    }
    case WATCHING_KIND: {
      const watching = entry.data as unknown as WatchingData
      return [{ type: 'watching', id, ...watching }]
    }
    case REPLY_KIND: {
      const items = toReplies(id, entry.data as unknown as ReplyData)
      const last = items.at(-1)
      if (retryable && last?.type === 'reply') {
        last.retry = entry.id
      }
      return items
    }
    default:
      return []
  }
}

type ReplyItem = Extract<TranscriptItem, { type: 'reply' }>

/** A copied reply: an item per message the Familiar wrote, with its tools' results. */
function toReplies(id: string, reply: ReplyData): TranscriptItem[] {
  const calls = new Map<string, ToolCall>()
  // Room routing records spans in the nonempty assistant texts joined by newlines.
  let offset = 0
  const items = reply.messages.flatMap<ReplyItem>((message: Message, index) => {
    if (message.role === 'toolResult') {
      settle(calls, message)
      return []
    }
    if (message.role !== 'assistant') {
      return []
    }
    const item = toReply(`${id}:${index}`, reply.familiar, message, calls)
    const mentions = reply.mentions
      ?.filter(
        ({ start, end }) => start >= offset && end <= offset + item.text.length,
      )
      .map((mention) => ({
        ...mention,
        start: mention.start - offset,
        end: mention.end - offset,
      }))
    if (item.text) {
      offset += item.text.length + 1
    }
    return [
      {
        ...item,
        ...(mentions?.length && { mentions }),
        name: reply.name,
        ...(reply.outcome === 'quiet' && { quiet: true as const }),
      },
    ]
  })
  const shown = items.at(-1)
  if (shown && reply.images?.length) {
    shown.images = reply.images
  }
  if (shown && reply.files?.length) {
    shown.files = reply.files
  }
  const error =
    reply.outcome === 'failed' ? failureText(reply.failure) : undefined
  if (!error && (reply.outcome !== 'stopped' || items.length > 0)) {
    return items
  }
  const last = items.at(-1)
  // Says why on its last item, unless the model's own error already does.
  if (last?.type === 'reply') {
    last.error ??= error
    return items
  }
  // A stop or failure note can have no assistant messages.
  return [
    {
      type: 'reply',
      id,
      familiar: reply.familiar,
      name: reply.name,
      text: '',
      thinking: '',
      toolCalls: [],
      at: reply.at,
      stopped: reply.outcome === 'stopped',
      ...(error && { error }),
    },
  ]
}

/** Why a reply failed, in words, from the reason and detail Pi settled it with. */
function failureText(failure: ReplyData['failure']) {
  const detail = failure?.detail
  switch (failure?.reason) {
    case 'model_error':
      return detail ? `The model failed: ${detail}` : 'The model failed.'
    case 'no_model':
      return detail
        ? `No model to answer with: ${detail}`
        : 'No model to answer with.'
    case 'turn_limit':
      return detail
        ? `Stopped at its limit of ${detail}.`
        : 'Stopped at its turn limit.'
    case 'restart_limit':
      return 'Interrupted too many times to finish.'
    case 'interrupted':
      return 'Interrupted before it finished.'
    default:
      return 'The reply failed.'
  }
}

/** Match Pi's live tool slots to the current model's call arguments, when available. */
function liveTools(
  message?: AssistantMessage,
  slots?: readonly ToolSlot[],
  nested?: readonly NestedToolSlot[],
) {
  const calls = new Map<string, ToolCall>()
  for (const block of message?.content ?? []) {
    if (block.type === 'toolCall') {
      const { id, name, arguments: args } = block
      calls.set(id, {
        id,
        name,
        arguments: args,
        status: 'running',
        output: '',
      })
    }
  }
  for (const slot of slots ?? []) {
    const made =
      scriptCalls(slot.name, slot.details) ??
      nested
        ?.filter(({ parentCallId }) => parentCallId === slot.callId)
        .map(({ callId, name, summary }) => ({
          id: callId,
          name,
          status: summary ? (summary.isError ? 'error' : 'done') : 'running',
          ...(summary?.error && { error: summary.error }),
        }))
    calls.set(slot.callId, {
      id: slot.callId,
      name: slot.name,
      arguments: calls.get(slot.callId)?.arguments ?? {},
      status: slot.status === 'done' ? 'done' : 'running',
      output: slot.output ?? '',
      details: slot.details,
      ...(made?.length && { calls: made }),
    })
  }
  return [...calls.values()]
}

/** The calls a finished `codemode` script made, from its result's details. */
function scriptCalls(name: string, details: unknown): NestedCall[] | undefined {
  if (
    name !== CODEMODE_TOOL_NAME ||
    typeof details !== 'object' ||
    details === null ||
    !Array.isArray((details as CodemodeToolDetails).calls)
  ) {
    return undefined
  }
  return (details as CodemodeToolDetails).calls.map(
    ({ id, name, status, error }) => ({
      id: String(id),
      name,
      status: status === 'ok' ? 'done' : status,
      ...(error && { error }),
    }),
  )
}

export const assistantText = (message?: AssistantMessage) =>
  (message?.content ?? [])
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')

function toReply(
  id: string,
  familiar: number,
  message: AssistantMessage,
  calls: Map<string, ToolCall>,
): ReplyItem {
  let thinking = ''
  const toolCalls: ToolCall[] = []
  for (const block of message.content) {
    if (block.type === 'thinking') {
      thinking += block.thinking
    } else if (block.type === 'toolCall') {
      const call: ToolCall = {
        id: block.id,
        name: block.name,
        arguments: block.arguments,
        status: 'running',
        output: '',
      }
      calls.set(call.id, call)
      toolCalls.push(call)
    }
  }
  return {
    type: 'reply',
    id,
    familiar,
    text: assistantText(message),
    thinking,
    toolCalls,
    at: message.timestamp,
    stopped: message.stopReason === 'aborted',
    ...(message.stopReason === 'error' && { error: message.errorMessage }),
  }
}

/** Marks the call `result` answers with its outcome. */
function settle(calls: Map<string, ToolCall>, result: ToolResultMessage) {
  const call = calls.get(result.toolCallId)
  if (call) {
    call.status = result.isError ? 'error' : 'done'
    call.output = textOf(result.content)
    call.details = result.details
    const made = scriptCalls(call.name, result.details)
    if (made?.length) {
      call.calls = made
    }
  }
}

const textOf = (content: UserMessage['content']) =>
  typeof content === 'string'
    ? content
    : content.map((part) => (part.type === 'text' ? part.text : '')).join('')
