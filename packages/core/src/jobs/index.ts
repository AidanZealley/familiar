import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  AgentDoc,
  configure,
  defineExtension,
  hook,
  section,
  ToolTask,
  type ConversationId,
  type Harness,
  type RegistrySnapshot,
  type Tx,
} from '@earendil-works/pi-durable'
import type { ImagesApi } from '../images/index.ts'
import { closedTo, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import type { TurnTask } from '../rooms/turn.ts'
import type { FamiliarTool } from '../tools.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { jobIn, Jobs, MAX_JOB_STEPS, type JobId } from './jobs.ts'
import { CHAT_GUIDANCE, jobHolds, OUT_OF_STEPS } from './prompts.ts'
import { createJobTask } from './task.ts'
import { jobTools } from './tools.ts'
import { watchJobs } from './watch.ts'

/**
 * Background jobs: long work a Familiar does out of sight while its chat
 * goes on. The pattern is a background subagent: one task owns the job (see
 * task.ts), a conversation of the Familiar's own does it, and only its report
 * reaches the chat, as an ordinary turn in the room it was asked for in.
 *
 * State, each with one writer:
 * - `Jobs`: which are under way. Filled by `start_job`, emptied by the job's
 *   task with its report. A Familiar's removal empties it too.
 * - The job's task: where it has got to.
 * - The Familiar's `work` conversation: set up by `start_job` and driven by
 *   the task, one job at a time, each from a reset.
 *
 * Derived, never stored: what a job is doing, whether it needs a person
 * (watch.ts), and that it has the exclusive tools to itself (below).
 */

export { Jobs, MAX_JOB_STEPS, type JobId } from './jobs.ts'
export type { Job, JobListing, RoomJobs } from './watch.ts'
export { jobListings } from './watch.ts'

/** The chat's extension: its job tools, and what a job holds. */
export const JOBS_EXTENSION = 'familiar.jobs'

/** The rules of a job itself: only the `work` conversation selects it. */
export const WORK_EXTENSION = 'familiar.job'

/**
 * What a job does without, of its chat's extensions: how the chat talks to
 * people and rooms, and everything that sets up more work for later.
 */
const CHAT_ONLY: ReadonlySet<string> = new Set([
  JOBS_EXTENSION,
  'familiar.conversation',
  'familiar.rooms',
  'familiar.schedules',
  'familiar.monitors',
])

const context = BACKGROUND_CONTEXT

export function createJobs(
  harness: Harness,
  options: {
    turn: TurnTask
    images: ImagesApi
    registry: () => RegistrySnapshot
    /** The most tool rounds a job takes. Default `MAX_JOB_STEPS`. */
    maxSteps?: number
    now: () => number
  },
) {
  const task = createJobTask(harness, options.turn, options.images)

  /** Gives `work` what its Familiar's chat has now, less what's the chat's alone. */
  const equip = async (tx: Tx, familiar: FamiliarId, work: ConversationId) => {
    const { extensions } = await tx.doc(AgentDoc, familiar)
    const names = (Array.isArray(extensions) ? extensions : []) as string[]
    await configure(tx, work, {
      // Its own first, so its rule on tools comes before any that asks.
      extensions: [
        WORK_EXTENSION,
        ...names.filter((name) => !CHAT_ONLY.has(name)),
      ].map((name) => ({ name })),
    })
  }

  /** Stops a job and waits until it has: its report says it was. */
  const stop = async (job: JobId) => {
    await harness.abortTask(job, context)
    await harness.waitForTask(job, context)
  }

  const isExclusive = (name: string) =>
    options
      .registry()
      .tools()
      .some(
        ({ tool }) =>
          tool.name === name && (tool as FamiliarTool).exclusive === true,
      )

  return {
    /**
     * For chats. Install it before questions', so no one is asked to approve
     * a call that a job then refuses.
     */
    extension: defineExtension({
      name: JOBS_EXTENSION,
      tasks: [task],
      tools: jobTools({
        task,
        maxSteps: options.maxSteps ?? MAX_JOB_STEPS,
        now: options.now,
        equip,
        stop,
      }),
      sections: [section('jobs', () => CHAT_GUIDANCE, { tag: false })],
      hooks: [
        hook(ToolTask, {
          beforeTool: async ({ name }, api, context) => {
            const job = (await api.snapshot(Jobs, context))?.[
              api.conversationId
            ]
            return job && isExclusive(name)
              ? { block: jobHolds(job.title) }
              : undefined
          },
        }),
      ],
    }),
    /** For `work` conversations. */
    workExtension: defineExtension({
      name: WORK_EXTENSION,
      hooks: [
        hook(ToolTask, {
          // Refused rather than withdrawn: changing the tools a request
          // offers would lose the provider's prompt cache for the report.
          beforeTool: async (_call, api, context) =>
            jobIn(await api.snapshot(Jobs, context), api.conversationId)
              ?.phase === 'reporting'
              ? { block: OUT_OF_STEPS }
              : undefined,
        }),
      ],
    }),
    /** Has any job of `familiar`'s follow a change to what its chat uses, in that commit. */
    reequip: async (tx: Tx, familiar: FamiliarId) => {
      const job = (await tx.doc(Jobs))[familiar]
      if (job) {
        await equip(tx, familiar, job.work)
      }
    },
    /** Stops the job `id` if it's `room`'s; otherwise does nothing. */
    stopIn: async (room: RoomId, id: JobId) => {
      const jobs = Object.values((await harness.snapshot(Jobs, context)) ?? {})
      if (jobs.some((job) => job.id === id && job.room === room)) {
        await stop(id)
      }
    },
    /**
     * Stops each job whose Familiar can no longer report to its room: closed,
     * or left. Call it after any change to a room.
     */
    stopHomeless: async () => {
      const homeless = await harness.commit(async (tx) => {
        const { rooms } = await tx.doc(Rooms)
        const found: JobId[] = []
        for (const { id, familiar, room } of Object.values(
          await tx.doc(Jobs),
        )) {
          const record = rooms[room]
          if (
            !record ||
            !membersOf(record).includes(familiar) ||
            (await closedTo(tx, record))
          ) {
            found.push(id)
          }
        }
        return found
      }, context)
      await Promise.all(homeless.map(stop))
    },
    watch: (room: RoomId) => watchJobs(harness, room),
  }
}
