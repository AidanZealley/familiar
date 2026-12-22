import type { Message } from '@earendil-works/pi-ai'
import {
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  type EntryId,
  type EntryRecord,
  type Harness,
} from '@earendil-works/pi-durable'
import type { InRoom } from '../conversation/message.ts'
import { filesForPerson } from '../files/index.ts'
import {
  claimImages,
  IMAGE_LIMITS,
  imagesForPerson,
  type ImageId,
  type ImagesApi,
} from '../images/index.ts'
import { fromBase64 } from '../images/prepare.ts'
import { entriesOf } from '../pi/entries.ts'
import { Familiars, familiarIn } from '../workspace/familiars.ts'
import {
  mentionsIn,
  postAll,
  REPLY_KIND,
  replyText,
  type ReplyData,
} from './log.ts'
import { membersOf, Rooms } from './rooms.ts'
import type { TurnTask } from './turn.ts'

/**
 * A run's answer, posted to the room its input came from when the run ends.
 * Pi asks the `afterRun` hook after a final answer, and keeps the chat busy
 * until the task it returns ends, so the next input waits for the reply.
 * The hook only asks for the task, as Pi may ask it again; the task posts
 * the reply keyed by the answer, with the deliveries it causes, in one
 * commit, so a rerun posts nothing twice. A run that stayed quiet ends with
 * `terminate` and posts nothing. The images its tools meant the person to
 * see are uploaded first, as a person's are, and claimed as it's posted. The
 * files they attached are kept already.
 */

/** A run's range in its chat, as `afterRun` gave it. */
type AnswerInput = { first: number; answer: number; last: number }

export const ANSWER_TASK = 'familiar.answer'

/** Whether an entry is an input that starts a run, rather than part of one. */
const isInput = (entry: EntryRecord) =>
  !entry.head && !!entry.model?.some((message) => message.role === 'user')

/**
 * A tool's result without its images, which stay in the Familiar's chat: the
 * reply refers to those meant for the person, and a run's screenshots could
 * together take more than a host stores in one record.
 */
const withoutImages = (message: Message): Message =>
  message.role === 'toolResult'
    ? {
        ...message,
        content: message.content.filter((part) => part.type !== 'image'),
      }
    : message

export function createAnswer(
  harness: Harness,
  turn: TurnTask,
  images: ImagesApi,
) {
  /** Stores the images in `messages` for the person. One that can't be isn't shown. */
  const upload = async (messages: Message[]) => {
    const ids = new Set<ImageId>()
    for (const { data } of imagesForPerson(messages)) {
      if (ids.size === IMAGE_LIMITS.count) {
        break
      }
      try {
        ids.add((await images.upload(fromBase64(data))).id)
      } catch {
        // The reply matters more. If the workspace closed, posting fails too.
      }
    }
    return [...ids]
  }

  const Answer = defineTask<AnswerInput, { phase: 'post' }, null>({
    name: ANSWER_TASK,
    version: 1,
    initial: () => ({ phase: 'post' }),
    phases: {
      post: async (task, runtime, context) => {
        const { first, answer, last } = task.input
        const chat = runtime.conversationId
        // The entries of a run that's ended don't change.
        const { input, messages } = await harness.commit(async (tx) => {
          // The run's one input, and what it said and did. A boundary can
          // place writes before the input.
          let input: InRoom | undefined
          const messages: Message[] = []
          for await (const entry of entriesOf(tx, {
            conversationId: chat,
            minEntryId: first as EntryId,
            maxEntryId: last as EntryId,
            order: 'ascending',
          })) {
            if (!input && isInput(entry)) {
              input = (entry.data ?? {}) as InRoom
            } else if (
              entry.kind === 'pi.assistant' ||
              entry.kind === 'pi.tool-result'
            ) {
              messages.push(...(entry.model ?? []))
            }
          }
          return { input, messages }
        }, context)
        const { room, entry: cause } = input ?? {}
        const shown = room === undefined ? [] : await upload(messages)

        return runtime.commit(async (tx) => {
          const done = {
            status: 'terminal',
            outcome: { status: 'completed', result: null },
          } as const
          const { familiars } = await tx.doc(Familiars)
          const familiar = familiarIn({ familiars }, chat)
          const record =
            room === undefined ? undefined : (await tx.doc(Rooms)).rooms[room]
          if (
            familiar === undefined ||
            familiar !== chat ||
            !record ||
            cause === undefined
          ) {
            return done
          }
          const caused = await tx.entry(cause)
          const depth =
            (caused?.kind === REPLY_KIND
              ? ((caused.data as unknown as ReplyData).depth ?? 0)
              : 0) + 1
          const refs = await claimImages(tx, shown)
          const files = filesForPerson(messages)
          const data: ReplyData = {
            familiar,
            name: familiars[familiar].name,
            cause,
            outcome: 'answered',
            depth,
            messages: messages.map(withoutImages),
            ...(refs.length && { images: refs }),
            ...(files.length && { files }),
            at: runtime.now(),
          }
          const others = membersOf(record)
            .filter((other) => other !== familiar && familiars[other])
            .map((id) => ({ id, name: familiars[id].name }))
          const mentions = mentionsIn(replyText(data), others)
          await postAll(tx, turn, room!, [
            {
              entry: {
                kind: REPLY_KIND,
                data: { ...data, ...(mentions.length && { mentions }) },
              },
              requestId: `reply:${answer}`,
            },
          ])
          return done
        }, context)
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
  })

  return {
    task: Answer,
    hook: hook(GenerationTask, {
      afterRun: ({ reason, first, answer, last }) =>
        reason === 'answer'
          ? { tasks: [hookTask(Answer, { first, answer, last })] }
          : undefined,
    }),
  }
}
