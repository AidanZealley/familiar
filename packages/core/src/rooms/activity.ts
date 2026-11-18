import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  InboxDoc,
  LiveDoc,
  type ConversationId,
  type EntryId,
  type Harness,
  type InboxState,
  type LiveState,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import { derivedWatch } from '../pi/watch.ts'
import { pendingIn, Questions, type Question } from '../questions/index.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { runsIn, Turns, type RoomId, type TurnRecord } from './rooms.ts'

/**
 * What a room shows of the work its turns are doing in their Familiars'
 * chats: each turn's place in its Familiar's queue, and its reply as it
 * streams. Derived from the room's turns in the turns document and those
 * chats' live state, never stored, and never anything from a Familiar's
 * other rooms.
 */

/** One turn in progress in a room, by its task's ID. */
export type TurnActivity = {
  familiar: FamiliarId
  /** The room entry it answers. */
  cause: EntryId
} & (
  | {
      /**
       * Waiting for its Familiar: `queued` behind work in this room, or not
       * yet delivered; `elsewhere` while its Familiar works in another room,
       * which isn't said.
       */
      status: 'queued' | 'elsewhere'
    }
  | {
      /** Its Familiar is answering it. */
      status: 'running'
      /** The reply so far, as Pi publishes it. */
      generation?: LiveState['generation']
      /** The current round's tool calls. */
      tools?: LiveState['tools']
      /** What its Familiar is waiting for the person to answer, oldest first. */
      questions?: Question[]
    }
)

export type RoomActivity = Record<string, TurnActivity>

/** The live state of the conversation a turn runs in, as far as read. */
export type Chat = {
  live: Readonly<LiveState> | null | undefined
  inbox: Readonly<InboxState> | null | undefined
}

/** The turns in `room`, of every room's. */
export const turnsIn = (
  turns: Readonly<Record<string, TurnRecord>> | null | undefined,
  room: RoomId | string,
) =>
  Object.fromEntries(
    Object.entries(turns ?? {}).filter(
      ([, turn]) => String(turn.room) === String(room),
    ),
  )

/** The room's turns, each placed against its Familiar's chat. */
export function activityOf(
  turns: Readonly<Record<string, TurnRecord>>,
  chatOf: (conversation: ConversationId) => Chat,
  questions?: Parameters<typeof pendingIn>[0],
): RoomActivity {
  // A run answering any of these inputs is this room's.
  const here = new Set(
    Object.values(turns).flatMap((turn) => turn.submission ?? []),
  )
  const activity: RoomActivity = {}
  for (const [task, turn] of Object.entries(turns)) {
    const { familiar, cause, submission } = turn
    const { live, inbox } = chatOf(runsIn(turn))
    const run = live?.run
    if (submission !== undefined && run?.inputs.includes(submission)) {
      const asking = pendingIn(questions, familiar)
      activity[task] = {
        familiar,
        cause,
        status: 'running',
        ...(live!.generation && { generation: live!.generation }),
        ...(live!.tools && { tools: live!.tools }),
        ...(asking.length > 0 && { questions: asking }),
      }
      continue
    }
    const waiting =
      submission === undefined ||
      !inbox ||
      inbox.items.some((item) => item.id === submission)
    // Settled, with its reply about to be copied in.
    if (!waiting) {
      activity[task] = { familiar, cause, status: 'running' }
      continue
    }
    // Only once its own input is known to wait: a run that starts as it's
    // delivered would otherwise look like another room's for a commit.
    const elsewhere =
      submission !== undefined &&
      !!run &&
      !run.inputs.some((input) => here.has(input))
    activity[task] = {
      familiar,
      cause,
      status: elsewhere ? 'elsewhere' : 'queued',
    }
  }
  return activity
}

const context = BACKGROUND_CONTEXT

/**
 * Familiars' chats' live state, for a derived watch of turns: `follow`
 * makes `derived` follow a Familiar's chat from the first of its turns
 * it's given until the watch stops, and `chatOf` reads what it has.
 */
export function chatsOf(harness: Harness) {
  const chats = new Map<
    ConversationId,
    { live?: WatchHandle<Chat['live']>; inbox?: WatchHandle<Chat['inbox']> }
  >()
  return {
    chatOf: (conversation: ConversationId): Chat => {
      const chat = chats.get(conversation)
      return { live: chat?.live?.value, inbox: chat?.inbox?.value }
    },
    follow: (
      derived: ReturnType<typeof derivedWatch>,
      turns: Readonly<Record<string, TurnRecord>> | null | undefined,
    ) => {
      for (const conversation of Object.values(turns ?? {}).map(runsIn)) {
        if (chats.has(conversation)) {
          continue
        }
        const chat: {
          live?: WatchHandle<Chat['live']>
          inbox?: WatchHandle<Chat['inbox']>
        } = {}
        chats.set(conversation, chat)
        // A Familiar's chat is set up with both documents when it opens, and
        // a fork when it's made.
        void Promise.all([
          harness.watchDoc(LiveDoc, conversation, context),
          harness.watchDoc(InboxDoc, conversation, context),
        ]).then(([live, inbox]) => {
          chat.live = live
          chat.inbox = inbox
          if (live) {
            derived.follow(live)
          }
          if (inbox) {
            derived.follow(inbox)
          }
        }, derived.end)
      }
    },
  }
}

/**
 * `room`'s activity, live. Follows each Familiar's chat from the first turn
 * it has here until the watch stops.
 */
export async function watchActivity(
  harness: Harness,
  room: RoomId,
): Promise<WatchHandle<RoomActivity>> {
  // Opening the workspace creates the turns document.
  const turns = (await harness.watchDoc(Turns, context))!
  const questions = (await harness.watchDoc(Questions, context))!
  const chats = chatsOf(harness)
  const derived = derivedWatch(() =>
    activityOf(turnsIn(turns.value, room), chats.chatOf, questions.value),
  )
  derived.follow(turns, () => chats.follow(derived, turnsIn(turns.value, room)))
  derived.follow(questions)
  return derived.watch
}
