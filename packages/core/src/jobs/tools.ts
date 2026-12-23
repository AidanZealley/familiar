import {
  AgentDoc,
  configure,
  ConversationIdle,
  InboxDoc,
  LiveDoc,
  ResetEntry,
  type ConversationId,
  type EntryId,
  type ToolExecutionApi,
  type Tx,
} from '@earendil-works/pi-durable'
import * as schema from '@earendil-works/pi-schema'
import {
  MESSAGE_KIND,
  type Author,
  type InRoom,
  type MessageData,
} from '../conversation/message.ts'
import { entriesOf } from '../pi/entries.ts'
import { closedTo, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { callInput, defineTool, toolAuthor } from '../tools.ts'
import {
  familiarFor,
  familiarRecord,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { JOB_LIMITS, Jobs, type JobId, type JobRecord } from './jobs.ts'
import { jobInstructions } from './prompts.ts'
import { jobInput, lastWords, workSince, type JobTask } from './task.ts'

/** A Familiar's own tools for its background job, in its chat. */

/** A job that can't be started or changed; the message says why, to the model. */
class JobError extends Error {}

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

const named = ({ title }: Pick<JobRecord, 'title'>) => JSON.stringify(title)

/** Where a call was asked for: its Familiar, and the room it answers in. */
async function askedIn(tx: Tx, api: ToolExecutionApi) {
  const input = await callInput(tx, api.taskId)
  return {
    familiar: await familiarFor(tx, api.conversationId),
    input,
    room: (input?.data as InRoom | undefined)?.room as RoomId | undefined,
  }
}

/**
 * The job of the Familiar a call is in. Throws a JobError if it has none, or
 * if it was asked for in another room, whose business stays there.
 */
async function jobHere(tx: Tx, api: ToolExecutionApi): Promise<JobRecord> {
  const { familiar, room } = await askedIn(tx, api)
  const job = (await tx.doc(Jobs))[familiar]
  if (!job) {
    throw new JobError('You have no background job running.')
  }
  if (job.room !== room) {
    throw new JobError(
      'Your background job was asked for in another room, so it can only be looked at or changed from there.',
    )
  }
  return { ...job, author: { ...job.author } }
}

/** The conversation `familiar` does jobs in, made by its first. */
async function workOf(tx: Tx, familiar: FamiliarId): Promise<ConversationId> {
  const record = await familiarRecord(tx, familiar)
  if (record.work === undefined) {
    record.work = (
      await tx.createConversation({ ownership: { kind: 'ownerless' } })
    ).id
    // Watches attach to these, which Pi otherwise makes on first use.
    await tx.doc(LiveDoc, record.work)
    await tx.doc(InboxDoc, record.work)
  }
  return record.work
}

export function jobTools(options: {
  task: JobTask
  maxSteps: number
  now: () => number
  /** Sets which extensions `work` has, from the chat's. */
  equip: (tx: Tx, familiar: FamiliarId, work: ConversationId) => Promise<void>
  stop: (job: JobId) => Promise<void>
}) {
  const { task, maxSteps } = options

  /** Starts a job, in the commit `tx`, if the slot is free and it may. */
  const start = async (
    tx: Tx,
    api: ToolExecutionApi,
    title: string,
    brief: string,
  ) => {
    // Reads before writes: a transaction cannot read tables after writing.
    const { familiar, input, room } = await askedIn(tx, api)
    if (input?.kind !== MESSAGE_KIND || room === undefined) {
      throw new JobError(
        "Only a person's message can start a background job. Do this here, or suggest it.",
      )
    }
    const record = (await tx.doc(Rooms)).rooms[room]
    if (
      !record ||
      (await closedTo(tx, record)) ||
      !membersOf(record).includes(familiar)
    ) {
      throw new JobError("You're no longer in this room.")
    }
    const jobs = await tx.doc(Jobs)
    const running = jobs[familiar]
    if (running) {
      throw new JobError(
        running.room === room
          ? `You're already doing ${named(running)} in the background, one job at a time. Pass a change on with tell_job, or offer to do this after it.`
          : "You're already doing a job in the background for another room, one job at a time. Offer to do this after it.",
      )
    }
    const author: Author = { ...(input.data as MessageData).author }
    const work = await workOf(tx, familiar)
    const { model, thinkingLevel } = await tx.doc(AgentDoc, familiar)
    await configure(tx, work, {
      model: model ? { ...model } : null,
      thinkingLevel: thinkingLevel ?? null,
      instructions: jobInstructions(maxSteps),
      maxTurns: maxSteps,
    })
    await options.equip(tx, familiar, work)
    const reset = await tx.appendEntry(ResetEntry, work, { head: 'self' })
    // Background: it outlives the turn that starts it, and a room's Stop.
    const id = await tx.createTask(
      task,
      { familiar, work, reset: reset.id, title, brief, author },
      {
        ownership: { kind: 'conversation' },
        conversationId: familiar,
        background: true,
      },
    )
    jobs[familiar] = {
      id,
      familiar,
      work,
      room,
      author,
      title,
      startedAt: options.now(),
      phase: 'working',
    }
  }

  const bounded = (value: string, limit: number, what: string) => {
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > limit) {
      throw new JobError(`${what} needs 1 to ${limit} characters.`)
    }
    return trimmed
  }

  const startJob = defineTool({
    name: 'start_job',
    description:
      "Do a long job in the background while you keep chatting: you do it out of sight with the same tools, and its report comes back to this room. Use it when asked to, or by your own choice for anything likely to take more than about a minute, such as modelling a part or working through a site on your computer. Do quick things here instead. You have one job at a time, and only it can use your computer while it runs. Afterwards say in a few words that you've started, and end your turn.",
    parameters: schema.obj({
      title: schema.str({
        description:
          'A few words people see while it runs, such as "Model the bracket"',
      }),
      brief: schema.str({
        description:
          'Everything it needs, as it sees none of this chat: what to do, every detail and preference given, file IDs, and what to report.',
      }),
    }),
    execute: async (args, api, context) => {
      const title = bounded(args.title, JOB_LIMITS.title, 'title')
        // It's shown on one line.
        .replace(/\s+/g, ' ')
      const brief = bounded(args.brief, JOB_LIMITS.brief, 'brief')
      await api.commit((tx) => start(tx, api, title, brief), context)
      return text(
        `Started ${JSON.stringify(title)} in the background. Its report will come to this room.`,
      )
    },
  })

  const checkJob = defineTool({
    name: 'check_job',
    description: 'See how your background job is getting on.',
    parameters: schema.obj({}),
    replay: 'safe',
    execute: async (_args, api, context) =>
      text(
        await api.commit(async (tx) => {
          const job = await jobHere(tx, api)
          const { run } = await tx.doc(LiveDoc, job.work)
          const steps = run?.turns ?? 0
          const messages = await workSince(
            tx,
            job.work,
            await newestReset(tx, job.work),
          )
          const calls = messages
            .flatMap((message) =>
              message.role === 'assistant'
                ? message.content.flatMap((part) =>
                    part.type === 'toolCall' ? [part.name] : [],
                  )
                : [],
            )
            .slice(-5)
          const minutes = Math.floor((options.now() - job.startedAt) / 60_000)
          return [
            `${named(job)}: ${job.phase === 'reporting' ? 'writing its report' : 'working'}, ${minutes} min so far, ${steps} of ${maxSteps} rounds of tool calls.`,
            ...(calls.length ? [`Latest tools: ${calls.join(', ')}.`] : []),
            `Latest words: ${lastWords(messages).slice(0, 1_000) || 'none yet'}`,
          ].join('\n')
        }, context),
      ),
  })

  const tellJob = defineTool({
    name: 'tell_job',
    description:
      'Pass a change on to your background job, such as "make it 5 mm thicker". It reads it after its current step. Only for the person who asked for the job.',
    parameters: schema.obj({
      message: schema.str({
        description: 'The change in full, as it sees none of this chat.',
      }),
    }),
    // The job is told once per call, by its request ID.
    replay: 'safe',
    execute: async (args, api, context) => {
      const message = bounded(args.message, JOB_LIMITS.brief, 'message')
      const job = await api.commit((tx) => jobHere(tx, api), context)
      const work = (await api.conversation(job.work, context))!
      try {
        await api.commit(async (tx) => {
          // Read again with the change, so it can't reach a later job.
          const job = await jobHere(tx, api)
          const author = await toolAuthor(tx, api.taskId)
          // Its tools act for whoever asked for it, so only they direct it.
          if (author?.id !== job.author.id) {
            throw new JobError(`Only ${job.author.name} can change this job.`)
          }
          if (job.phase === 'reporting') {
            throw new JobError(
              `${named(job)} is out of steps and writing its report, so it takes no more changes.`,
            )
          }
          await work.admit(tx, {
            ...jobInput(job.id, job, `change:${api.taskId}`, message),
            whenBusy: 'steer',
            // Never starts it again once it's done: see task.ts.
            whenIdle: 'reject',
          })
        }, context)
      } catch (error) {
        if (error instanceof ConversationIdle) {
          throw new JobError(
            `${named(job)} is just starting or finishing, so it didn't take the change. Its report will come soon.`,
          )
        }
        throw error
      }
      return text(`Passed on to ${named(job)}.`)
    },
  })

  const stopJob = defineTool({
    name: 'stop_job',
    description: 'Stop your background job for good, when someone here asks.',
    parameters: schema.obj({}),
    replay: 'safe',
    execute: async (_args, api, context) => {
      const job = await api.commit((tx) => jobHere(tx, api), context)
      await options.stop(job.id)
      return text(`Stopped ${named(job)}.`)
    },
  })

  return [startJob, checkJob, tellJob, stopJob]
}

/** The reset `work`'s newest job began at. */
async function newestReset(
  tx: Tx,
  work: ConversationId,
): Promise<EntryId | undefined> {
  for await (const entry of entriesOf(tx, { conversationId: work })) {
    if (ResetEntry.is(entry)) {
      return entry.id
    }
  }
  return undefined
}
