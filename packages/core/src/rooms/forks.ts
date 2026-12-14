import type { Context } from '@earendil-works/chord/context'
import type {
  AssistantMessage,
  Message,
  UserMessage,
} from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'
import {
  CompactionEntry,
  InboxDoc,
  LiveDoc,
  type ConversationId,
  type EntryRecord,
  type Harness,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import {
  HANDOFF_KIND,
  MESSAGE_KIND,
  RUN_KIND,
  SCHEDULED_KIND,
  type RunData,
} from '../conversation/message.ts'
import { placeOf } from '../memory/exchanges.ts'
import { entriesOf } from '../pi/entries.ts'
import { localMinute } from '../time.ts'
import { ForkOf, type FamiliarId } from '../workspace/familiars.ts'
import type { HandoffData, RoomMessageData, RoomScheduledData } from './log.ts'
import { Rooms, Turns } from './rooms.ts'

/**
 * One mind, many forks (trial, behind `FAMILIAR_FORKS=1`). A Familiar's chat
 * becomes its mind: it never runs a model, and holds every finished exchange
 * from every room. Each turn forks it at its head, runs in the fork, in
 * parallel with every other, and on settling writes its input and a
 * condensed run back into it, in the commit that posts the room reply. The
 * turn task is the only writer of its fork and of its write-back; Pi orders
 * commits to the mind. See `.plans/parallel-forks.md`.
 */

/** Set when forks are on. */
export type Forks = {
  /**
   * Above about this many tokens of context, the mind is compacted after a
   * write-back, well below where a fork would compact its own copy.
   */
  mindLimit: number
}

/** The display-only entry that starts a mind with nothing in it, to fork at. */
const MIND_KIND = 'familiar.mind'

/** How long a tool's arguments and result may be in a written-back line. */
const ARGS_CHARS = 120
const RESULT_CHARS = 300
/** How much of another run's request a "Meanwhile:" line shows. */
const REQUEST_CHARS = 160

const short = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * Gives `familiar`'s mind an entry to fork at if it has none, as a new
 * Familiar's chat doesn't; true if it wrote one. A fork can't be taken at an
 * entry written in the same commit.
 */
export async function startMind(tx: Tx, familiar: FamiliarId) {
  if ((await tx.latestEntryId(familiar)) !== undefined) {
    return false
  }
  await tx.appendEntry(familiar, { kind: MIND_KIND })
  return true
}

/**
 * Forks `familiar`'s mind at its head, in the turn's `prepare` commit, and
 * records whose fork it is. Call after the commit's other table reads.
 */
export async function forkMind(tx: Tx, familiar: FamiliarId) {
  const head = await tx.latestEntryId(familiar)
  if (head === undefined) {
    throw new Error(`Familiar ${familiar}'s chat has no entry to fork at.`)
  }
  const fork = await tx.forkConversation(familiar, head, {
    ownership: { kind: 'ownerless' },
  })
  ;(await tx.doc(ForkOf, fork.id)).familiar = familiar
  // Created now, so a room's stream can watch them before the run starts.
  await tx.doc(LiveDoc, fork.id)
  await tx.doc(InboxDoc, fork.id)
  return fork.id
}

/** What a room entry asks for, as a "Meanwhile:" line shows it. */
function requestOf(entry: EntryRecord | undefined) {
  if (entry?.kind === MESSAGE_KIND) {
    const { author, text } = entry.data as RoomMessageData
    return `${author.name}: ${text}`
  }
  if (entry?.kind === SCHEDULED_KIND) {
    return `a reminder: ${(entry.data as RoomScheduledData).prompt}`
  }
  if (entry?.kind === HANDOFF_KIND) {
    return `a handoff: ${(entry.data as HandoffData).note}`
  }
  return 'something'
}

/**
 * The "Meanwhile:" lines for `task`: `familiar`'s other runs in progress,
 * read from the turns document in the turn's `prepare` commit, so they are
 * fixed with its input. Undefined when there are none.
 */
export async function meanwhile(
  tx: Tx,
  task: TaskId,
  familiar: FamiliarId,
  timeZone: string,
) {
  const turns = await tx.doc(Turns)
  const rooms = await tx.doc(Rooms)
  const lines: string[] = []
  for (const [id, turn] of Object.entries(turns)) {
    if (
      id === String(task) ||
      turn.familiar !== familiar ||
      turn.conversation === undefined
    ) {
      continue
    }
    const request = requestOf(await tx.entry(turn.cause))
    const since =
      turn.since === undefined
        ? ''
        : `, since ${localMinute(turn.since, timeZone).slice(11)}`
    lines.push(
      `- Run ${id} in ${placeOf(rooms, turn.room)}${since}: ${short(request, REQUEST_CHARS)}`,
    )
  }
  return lines.length
    ? [
        'Meanwhile: you are also working on these, each in a run of its own. You will see what each did once it finishes.',
        ...lines,
      ].join('\n')
    : undefined
}

/**
 * A turn's input as given to its fork: what it was shown, any "Meanwhile:"
 * lines, then the input itself, last, as the model expects.
 */
export const forkContent = (
  shown: string,
  input: string,
  lines: string | undefined,
) => [
  { type: 'text' as const, text: shown },
  ...(lines === undefined ? [] : [{ type: 'text' as const, text: lines }]),
  { type: 'text' as const, text: input },
]

/**
 * The same input as written back into the mind: without its "Meanwhile:"
 * lines, which say what was running then and would mislead later.
 */
const mindContent = (content: UserMessage['content']) =>
  typeof content === 'string' || content.length < 3
    ? content
    : [content[0]!, content.at(-1)!]

/**
 * A run as text: what it said, and one line per tool call with short
 * arguments and a short result, in order.
 */
export function condense(messages: Message[]) {
  const parts: ({ text: string } | { call: string })[] = []
  const calls = new Map<
    string,
    { name: string; args: string; result?: string }
  >()
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const part of message.content) {
        if (part.type === 'text' && part.text.trim()) {
          parts.push({ text: part.text.trim() })
        } else if (part.type === 'toolCall') {
          calls.set(part.id, {
            name: part.name,
            args: short(JSON.stringify(part.arguments ?? {}), ARGS_CHARS),
          })
          parts.push({ call: part.id })
        }
      }
    } else if (message.role === 'toolResult') {
      const call = calls.get(message.toolCallId)
      if (call) {
        const text = message.content
          .map((part) => (part.type === 'text' ? part.text : '[image]'))
          .join(' ')
        call.result = `${message.isError ? 'error: ' : ''}${short(text, RESULT_CHARS)}`
      }
    }
  }
  return parts
    .map((part) => {
      if ('text' in part) {
        return part.text
      }
      const call = calls.get(part.call)!
      return `↳ ${call.name}(${call.args}) → ${call.result ?? 'no result'}`
    })
    .join('\n')
}

/** What a settled run says about how it ended, after what it said. */
const endings: Record<RunData['outcome'], string | undefined> = {
  answered: undefined,
  quiet: undefined,
  failed: '[This run failed before it finished.]',
  stopped: '[This run was stopped.]',
}

/**
 * Writes a settled turn back into its Familiar's mind, in the commit `tx`
 * that ends the turn: its input as the fork received it, then one assistant
 * entry with the condensed run. Call after the commit's table reads.
 */
export async function writeBack(
  tx: Tx,
  familiar: FamiliarId,
  input: EntryRecord,
  messages: Message[],
  data: Omit<RunData, 'askedAt'>,
) {
  const asked = input.model![0] as UserMessage
  await tx.appendEntry(familiar, {
    kind: input.kind,
    ...(input.data !== undefined && { data: input.data }),
    model: [{ ...asked, content: mindContent(asked.content) }],
  })
  const last = messages.findLast(
    (message): message is AssistantMessage => message.role === 'assistant',
  )
  if (process.env.FAMILIAR_FORKS_COPY === '1') {
    // Probe: the run as the fork saw it, word for word. A tool call without
    // its result (a stopped run) is dropped so every call keeps its pair.
    const answered = new Set(
      messages.flatMap((m) => (m.role === 'toolResult' ? [m.toolCallId] : [])),
    )
    const copied = messages.filter(
      (m) =>
        m.role !== 'assistant' ||
        m.content.every((c) => c.type !== 'toolCall' || answered.has(c.id)),
    )
    const ending = endings[data.outcome]
    await tx.appendEntry(familiar, {
      kind: RUN_KIND,
      data: { ...data, askedAt: asked.timestamp } satisfies RunData,
      model: ending
        ? [...copied, { role: 'user', content: ending, timestamp: data.at }]
        : copied.length > 0
          ? copied
          : [{ role: 'user', content: '[Said nothing.]', timestamp: data.at }],
    })
    return
  }
  const text =
    [condense(messages), endings[data.outcome]].filter(Boolean).join('\n') ||
    '[Said nothing.]'
  const run: AssistantMessage = {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: last?.api ?? 'familiar',
    provider: last?.provider ?? 'familiar',
    model: last?.model ?? 'write-back',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: data.at,
  }
  await tx.appendEntry(familiar, {
    kind: RUN_KIND,
    data: { ...data, askedAt: asked.timestamp } satisfies RunData,
    model: [run],
  })
}

/**
 * About how many tokens of context the model would be sent from
 * `conversation`, without its prompt: the latest compaction's summary and
 * every entry from where it keeps on.
 */
export async function contextTokens(tx: Tx, conversation: ConversationId) {
  let tokens = 0
  let head: number | undefined
  for await (const entry of entriesOf(tx, {
    conversationId: conversation,
    order: 'descending',
  })) {
    if (head !== undefined && entry.id < head) {
      break
    }
    for (const message of entry.model ?? []) {
      tokens += estimateMessageTokens(message)
    }
    if (head === undefined && CompactionEntry.is(entry)) {
      head = entry.head
    }
  }
  return tokens
}

/**
 * Compacts `familiar`'s mind when its context is over `mindLimit` and no
 * compaction is under way there. Called after each write-back, so a crash
 * before it is made up by the next one. Pi places the summary at once,
 * since the mind never runs.
 */
export async function compactMind(
  harness: Harness,
  familiar: FamiliarId,
  { mindLimit }: Forks,
  context: Context,
) {
  const tokens = await harness.commit(
    (tx) => contextTokens(tx, familiar),
    context,
  )
  const live = await harness.snapshot(LiveDoc, familiar, context)
  if (tokens <= mindLimit || live?.compactions?.length) {
    return
  }
  console.log(
    `[forks] Compacting Familiar ${familiar}'s mind at ~${tokens} tokens (limit ${mindLimit}).`,
  )
  const mind = await harness.conversation(familiar, context)
  await mind?.compact(undefined, context)
}
