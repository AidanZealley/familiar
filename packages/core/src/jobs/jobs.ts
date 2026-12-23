import {
  defineDoc,
  type ConversationId,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import type { RoomId } from '../rooms/rooms.ts'
import type { FamiliarId } from '../workspace/familiars.ts'

/** A job's ID: its task's in Pi. */
export type JobId = TaskId

/** A job under way, from the commit that starts it to the one that ends it. */
export type JobRecord = {
  id: JobId
  familiar: FamiliarId
  /** The conversation it's done in (`FamiliarRecord.work`). */
  work: ConversationId
  /** The room it was asked for in, where its report goes. */
  room: RoomId
  /** Whose message asked for it: its tools act for them, and no one else. */
  author: Author
  /** What it is, in a few words, such as "Model the bracket". */
  title: string
  /** When it started, in ms since the epoch. */
  startedAt: number
  /**
   * `reporting` once it has taken all its steps: its tools are refused while
   * it writes up what it has.
   */
  phase: 'working' | 'reporting'
}

/**
 * The jobs under way, by FamiliarId: one slot each, so a Familiar has one job
 * at most. A record exists exactly while its job runs, so "is it busy with
 * one?" has no other answer. Written only by jobs/: starting fills the slot,
 * and the commit that posts the job's end empties it.
 */
export const Jobs = defineDoc<Record<string, JobRecord>>({
  kind: 'familiar.jobs',
  version: 1,
  scope: 'session',
  initial: () => ({}),
  checkpointWhen: () => true, // small: always store it whole
})

/** The job being done in `conversation`, or undefined for any other. */
export const jobIn = (
  jobs: Readonly<Record<string, JobRecord>> | null | undefined,
  conversation: ConversationId,
) => Object.values(jobs ?? {}).find(({ work }) => work === conversation)

/** `jobIn`, in the commit `tx`. */
export const jobOf = async (tx: Tx, conversation: ConversationId) =>
  jobIn(await tx.doc(Jobs), conversation)

/** Bounds on a job. Text is in UTF-16 code units, as JavaScript counts. */
export const JOB_LIMITS = {
  title: 80,
  /** A brief, or a change to it: what a message may hold would fill the call. */
  brief: 20_000,
  /** What a report adds to the chat for good: about 1,500 tokens. */
  report: 6_000,
} as const

/** The most tool rounds a job takes before it must report. */
export const MAX_JOB_STEPS = 150
