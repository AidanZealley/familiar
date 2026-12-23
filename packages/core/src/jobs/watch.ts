import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  LiveDoc,
  type ConversationId,
  type Harness,
  type LiveState,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import { derivedWatch } from '../pi/watch.ts'
import { pendingIn, Questions, type Question } from '../questions/index.ts'
import type { RoomId } from '../rooms/rooms.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { Jobs, type JobId, type JobRecord } from './jobs.ts'

/**
 * What a room shows of its Familiars' background jobs: derived from the
 * jobs' records, their questions and what they're doing, never stored.
 */

/** A background job under way. It's gone from `RoomJobs` once it ends. */
export type Job = {
  id: JobId
  familiar: FamiliarId
  /** What it is, in a few words. */
  title: string
  /** When it started, in ms since the epoch. */
  startedAt: number
  /** `asking` while it waits for a person to answer one of its `questions`. */
  status: 'running' | 'asking'
  /** The tool it's using now, by its name in Pi. */
  doing?: string
  /** What it's waiting for a person to answer, oldest first. */
  questions?: Question[]
}

/** A room's jobs under way, by FamiliarId: each has one at most. */
export type RoomJobs = Record<string, Job>

/** A job as a list shows it: whose, and whether it needs a person. */
export type JobListing = Pick<Job, 'familiar' | 'status'>

type JobsState = Readonly<Record<string, JobRecord>> | null | undefined
type QuestionsState = Parameters<typeof pendingIn>[0]

const jobsIn = (jobs: JobsState, room: RoomId | string) =>
  Object.values(jobs ?? {}).filter((job) => String(job.room) === String(room))

const statusOf = (questions: readonly Question[]) =>
  questions.length ? 'asking' : 'running'

/** `room`'s jobs, as a list shows them. */
export const jobListings = (
  jobs: JobsState,
  questions: QuestionsState,
  room: RoomId | string,
): JobListing[] =>
  jobsIn(jobs, room).map(({ familiar, id }) => ({
    familiar,
    status: statusOf(pendingIn(questions, familiar, id)),
  }))

/** The tool running now: a script's own call, if a script is what's running. */
const toolIn = (live: Readonly<LiveState> | null | undefined) =>
  [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].findLast(
    ({ status }) => status === 'running',
  )?.name

const context = BACKGROUND_CONTEXT

/** `room`'s jobs, live, following each one's conversation as it starts. */
export async function watchJobs(
  harness: Harness,
  room: RoomId,
): Promise<WatchHandle<RoomJobs>> {
  // Opening the workspace creates these.
  const jobs = (await harness.watchDoc(Jobs, context))!
  const questions = (await harness.watchDoc(Questions, context))!
  // Each job's conversation, null while its watch attaches.
  const lives = new Map<
    ConversationId,
    WatchHandle<Readonly<LiveState> | null> | null
  >()
  const derived = derivedWatch<RoomJobs>(() =>
    Object.fromEntries(
      jobsIn(jobs.value, room).map((job) => {
        const { id, familiar, title, startedAt } = job
        const asking = pendingIn(questions.value, familiar, id)
        const doing = toolIn(lives.get(job.work)?.value)
        return [
          familiar,
          {
            id,
            familiar,
            title,
            startedAt,
            status: statusOf(asking),
            ...(doing !== undefined && { doing }),
            ...(asking.length > 0 && { questions: asking }),
          },
        ]
      }),
    ),
  )
  const follow = () => {
    for (const { work } of jobsIn(jobs.value, room)) {
      if (!lives.has(work)) {
        lives.set(work, null)
        harness.watchDoc(LiveDoc, work, context).then(
          (live) => {
            if (live) {
              lives.set(work, live)
              derived.follow(live)
            }
          },
          () => derived.end(),
        )
      }
    }
  }
  derived.follow(jobs, follow)
  derived.follow(questions)
  return derived.watch
}
