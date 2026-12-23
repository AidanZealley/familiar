import type { Message } from '@earendil-works/pi-ai'
import {
  configure,
  defineTask,
  InboxDoc,
  LiveDoc,
  SubmissionSettled,
  type ConversationId,
  type EntryId,
  type Harness,
  type InputEntry,
  type InputSubmissionDraft,
  type SettledSubmissionRecord,
  type Tx,
} from '@earendil-works/pi-durable'
import {
  JOB_INPUT_KIND,
  JOB_KIND,
  textOf,
  type Author,
  type JobInputData,
  type JobOutcome,
} from '../conversation/message.ts'
import { filesForPerson } from '../files/index.ts'
import {
  claimImages,
  keepForPerson,
  type ImageId,
  type ImagesApi,
} from '../images/index.ts'
import { entriesOf } from '../pi/entries.ts'
import { post, type JobData } from '../rooms/log.ts'
import type { TurnTask } from '../rooms/turn.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { JOB_LIMITS, Jobs, type JobId } from './jobs.ts'
import { formatJobInput, OUT_OF_STEPS } from './prompts.ts'

/**
 * A background job, as the one task that owns it from start to end. It gives
 * the Familiar's `work` conversation the brief and sleeps until that settles,
 * so nothing runs while an approval waits for hours. Its last commit posts
 * the report, empties the job's slot and ends the task, together.
 *
 * A change to the job (`tell_job`) is admitted only while its run is
 * working, and wakes the task when it settles. The task ends only once
 * nothing it was told is unsettled, and by then an idle conversation takes no
 * change, so none is accepted and then lost.
 */

type JobInput = {
  familiar: FamiliarId
  work: ConversationId
  /** The reset the job's part of `work` begins at. */
  reset: EntryId
  title: string
  brief: string
  author: Author
}

type JobStep =
  | { phase: 'start' }
  /** Until what it was told under `key` settles. */
  | { phase: 'wait'; key: string }
  | {
      phase: 'report'
      outcome: JobOutcome
      failure?: JobData['failure']
    }

/** The rounds a report may take: a refused tool call or two, then words. */
const REPORT_STEPS = 3

/** What a job is told, as an input to `work` that wakes its task by `key`. */
export const jobInput = (
  job: JobId,
  { title, author }: { title: string; author: Author },
  key: string,
  text: string,
): InputSubmissionDraft => ({
  type: 'input',
  content: formatJobInput(title, text),
  requestId: `job:${job}:${key}`,
  notify: { taskId: job, key },
  entry: {
    kind: JOB_INPUT_KIND,
    data: { author, text } satisfies JobInputData,
  } as InputEntry,
})

const waitFor = (key: string) =>
  ({
    status: 'sleeping',
    signals: [SubmissionSettled.key(key)],
    checkpoint: { phase: 'wait', key },
  }) as const

/** The key of something `work` was told and hasn't settled, if any. */
async function unsettledIn(tx: Tx, work: ConversationId) {
  const { run } = await tx.doc(LiveDoc, work)
  const { items } = await tx.doc(InboxDoc, work)
  for (const id of [...(run?.inputs ?? []), ...items.map(({ id }) => id)]) {
    const key = (await tx.submission(id))?.notify?.key
    if (key !== undefined) {
      return key
    }
  }
  return undefined
}

/** What was said and done in `work` since `reset`, in order. */
export async function workSince(
  tx: Tx,
  work: ConversationId,
  reset: EntryId | undefined,
) {
  const messages: Message[] = []
  for await (const entry of entriesOf(tx, {
    conversationId: work,
    minEntryId: reset,
    order: 'ascending',
  })) {
    if (entry.kind === 'pi.assistant' || entry.kind === 'pi.tool-result') {
      messages.push(...(entry.model ?? []))
    }
  }
  return messages
}

/** The newest words in `messages`, cut to a report's length. */
export function lastWords(messages: readonly Message[]) {
  const text =
    messages
      .filter((message) => message.role === 'assistant')
      .map((message) => textOf(message).trim())
      .findLast(Boolean) ?? ''
  return text.length > JOB_LIMITS.report
    ? `${text.slice(0, JOB_LIMITS.report)}…`
    : text
}

export function createJobTask(
  harness: Harness,
  turn: TurnTask,
  images: ImagesApi,
) {
  /**
   * Ends `job`, in the commit `tx`: its report in its room and its slot
   * emptied. Does nothing for one whose Familiar was removed, slot and all.
   */
  const end = async (
    tx: Tx,
    job: JobId,
    { familiar }: JobInput,
    ending: Pick<JobData, 'outcome' | 'failure' | 'text' | 'files' | 'at'>,
    shown: readonly ImageId[] = [],
  ) => {
    const jobs = await tx.doc(Jobs)
    const record = jobs[familiar]
    if (record?.id !== job) {
      return
    }
    const { room, title, author } = record
    const refs = await claimImages(tx, shown)
    await post(
      tx,
      turn,
      room,
      {
        kind: JOB_KIND,
        data: {
          job,
          familiar,
          title,
          author: { ...author },
          ...ending,
          ...(refs.length && { images: refs }),
        },
      },
      `job:${job}`,
    )
    delete jobs[familiar]
  }

  return defineTask<JobInput, JobStep, null>({
    name: 'familiar.job',
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, context) => {
        const { work, brief } = task.input
        const handle = (await runtime.conversation(work, context))!
        await runtime.commit(async (tx) => {
          await handle.admit(tx, jobInput(task.id, task.input, 'brief', brief))
          return waitFor('brief')
        }, context)
      },

      wait: async (task, runtime, context) => {
        const { familiar, work } = task.input
        const { key } = task.state.checkpoint
        const told = await runtime.readSignal(SubmissionSettled, key, context)
        const settled =
          told?.kind === 'value'
            ? (told.value as SettledSubmissionRecord)
            : undefined
        const handle = (await runtime.conversation(work, context))!
        await runtime.commit(async (tx) => {
          const unsettled = await unsettledIn(tx, work)
          if (unsettled !== undefined) {
            return waitFor(unsettled)
          }
          const record = (await tx.doc(Jobs))[familiar]
          const limited = record?.phase === 'reporting'
          if (settled?.reason === 'turn_limit' && record && !limited) {
            record.phase = 'reporting'
            await configure(tx, work, { maxTurns: REPORT_STEPS })
            await handle.admit(
              tx,
              jobInput(task.id, task.input, 'report', OUT_OF_STEPS),
            )
            return waitFor('report')
          }
          return {
            status: 'running',
            checkpoint: {
              phase: 'report',
              ...(limited
                ? { outcome: 'limited' }
                : settled?.status === 'done'
                  ? { outcome: 'finished' }
                  : {
                      outcome: 'failed',
                      failure: {
                        reason: settled?.reason ?? 'faulted',
                        ...(typeof settled?.detail === 'string' && {
                          detail: settled.detail,
                        }),
                      },
                    }),
            },
          }
        }, context)
      },

      report: async (task, runtime, context) => {
        const { work, reset } = task.input
        const { outcome, failure } = task.state.checkpoint
        // The job is over, so its entries don't change.
        const messages = await harness.commit(
          (tx) => workSince(tx, work, reset),
          context,
        )
        const shown = await keepForPerson(images, messages)
        const files = filesForPerson(messages)
        await runtime.commit(async (tx) => {
          await end(
            tx,
            task.id,
            task.input,
            {
              outcome,
              ...(failure && { failure }),
              text: lastWords(messages),
              ...(files.length && { files }),
              at: runtime.now(),
            },
            shown,
          )
          return {
            status: 'terminal',
            outcome: { status: 'completed', result: null },
          }
        }, context)
      },
    },
    // Stopped by a person, or its Familiar was removed.
    abort: async (task, runtime, context) => {
      const work = await harness.conversation(task.input.work, context)
      await work?.abort(context, { background: true })
      await runtime.commit(async (tx) => {
        await end(tx, task.id, task.input, {
          outcome: 'stopped',
          text: '',
          at: runtime.now(),
        })
        return { status: 'terminal', outcome: { status: 'aborted' } }
      }, context)
    },
  })
}

export type JobTask = ReturnType<typeof createJobTask>
