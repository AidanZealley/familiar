import { defineTask, type EntryId, type Tx } from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import { claimImages } from '../images/store.ts'
import type { ImagesApi } from '../images/index.ts'
import type { ImageRef } from '../images/types.ts'
import { fromBase64 } from '../images/prepare.ts'
import type { NotificationContext, Notify } from '../notify.ts'
import type { NoticeData } from '../rooms/log.ts'
import { dmWith, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { notificationBody } from '../schedules/task.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  familiarRecord,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { MonitorStates } from './evaluator.ts'
import { Monitors, type Monitor, type Occurrence } from './monitors.ts'

/** Posts a notice to `room` once per request ID, in the commit `tx`. */
export type PostNotice = (
  tx: Tx,
  room: RoomId,
  notice: NoticeData,
  requestId: string,
) => Promise<EntryId>

/**
 * What to deliver, started in the commit that stores it: an occurrence, or
 * a follow-up monitor's sources gone silent since `silent`.
 */
type DeliveryInput = { familiar: FamiliarId; monitor: string } & (
  { occurrence: Occurrence } | { silent: number }
)

type Told = Extract<NotificationContext, { monitorId: string }>

type DeliveryStep =
  | { phase: 'deliver' }
  /** Posted, or with no room to post in: tells the host, then finishes. */
  | {
      phase: 'notify'
      /** Undefined for a quiet monitor, which notifies no one. */
      notification?: { title: string; body: string }
      creator?: Author
      proactivity?: Told['proactivity']
      about?: Told['about']
      /**
       * A follow-up occurrence's: when to tell again if it's still
       * unresolved. Absent on the repeat itself, so there's only one.
       */
      followUpAt?: number
    }
  /** Asleep until `followUpAt`, then tells again if it still fires. */
  | {
      phase: 'follow-up'
      notification: { title: string; body: string }
      creator?: Author
    }

const finished = {
  status: 'terminal',
  outcome: { status: 'completed', result: null },
} as const

const DELIVERY_TASK = 'familiar.monitors.delivery'

/**
 * Where `monitor`'s notices go, as schedules choose: the room it came from
 * while it's open to its Familiar, else its creator's DM, else nowhere. A
 * new DM is a write, so call it after the commit's reads.
 */
export async function noticeRoom(tx: Tx, monitor: Monitor) {
  const made = (await tx.doc(Rooms)).rooms[monitor.room]
  const open =
    made &&
    !(made.kind === 'room' && made.archived) &&
    membersOf(made).includes(monitor.familiar)
  return open
    ? monitor.room
    : monitor.creator
      ? await dmWith(tx, monitor.familiar, monitor.creator.id)
      : undefined
}

/**
 * The request ID a notice is posted under: one per occurrence, or per
 * monitor for its announcement, so a rerun can't post it twice.
 */
export const noticeRequest = (monitor: string, occurrence?: string) =>
  occurrence === undefined
    ? `monitor:${monitor}`
    : `notice:${monitor}:${occurrence}`

/** How long after its notice a follow-up occurrence, still unresolved, is told of again. */
export const FOLLOW_UP_AFTER_MS = 15 * 60_000

/**
 * One task per occurrence, created by `onFire` in the commit that stores
 * the firing, so it starts with the firing or not at all. It posts the
 * notice as written to the monitor's room, keyed by monitor and occurrence,
 * then tells the host, unless the monitor is quiet. A follow-up monitor's
 * task then sleeps, and tells once more if, when it wakes, the monitor is
 * still follow-up and this occurrence still fires. `onSilent` starts one
 * for a no-data notice the same way, with no picture and no repeat. A
 * monitor removed before it's delivered sends nothing. A crash between
 * notifying and finishing notifies again: better twice than never, as
 * schedules.
 */
export function createDeliveryTask(options: {
  post: PostNotice
  notify: Notify | undefined
  tools: ToolRunsApi
  images: ImagesApi
  now: () => number
}) {
  /** The picture `monitor` names, stored unclaimed; undefined if none came. */
  const takePicture = async (monitor: Monitor) => {
    if (!monitor.picture) {
      return undefined
    }
    const read = await options.tools.read({
      familiar: monitor.familiar,
      ...monitor.picture,
    })
    const image = read.outcome === 'read' ? read.images?.[0] : undefined
    return image
      ? options.images.upload(fromBase64(image.data)).catch(() => undefined)
      : undefined
  }

  return defineTask<DeliveryInput, DeliveryStep, null>({
    name: DELIVERY_TASK,
    version: 1,
    initial: () => ({ phase: 'deliver' }),
    phases: {
      deliver: async (task, runtime, context) => {
        const { familiar, monitor: id } = task.input
        const occurrence =
          'occurrence' in task.input ? task.input.occurrence : undefined
        const silent = 'silent' in task.input ? task.input.silent : undefined
        const current = async (tx: Tx) =>
          (await familiarDoc(tx, Monitors, familiar)).monitors[id]
        // A task commit returns its next state, not values, so read into this.
        let monitor: Monitor | undefined
        await runtime.commit(async (tx) => {
          // A copy: what a commit reads is only readable inside it.
          const found = await current(tx)
          monitor = found && (JSON.parse(JSON.stringify(found)) as Monitor)
          return monitor ? undefined : finished
        }, context)
        if (!monitor) {
          return
        }
        // Outside a commit, as it calls a tool; a rerun takes it again. A
        // no-data notice has nothing to show.
        const picture: ImageRef | undefined = occurrence
          ? await takePicture(monitor).catch(() => undefined)
          : undefined

        await runtime.commit(async (tx) => {
          // Removed meanwhile: nothing goes.
          const still = await current(tx)
          if (!still) {
            return finished
          }
          const name = (await familiarRecord(tx, familiar)).name
          const claimed = picture
            ? (await claimImages(tx, [picture.id]).catch(() => []))[0]
            : undefined
          const room = await noticeRoom(tx, still)
          const { title, text } = still.notice
          if (room !== undefined) {
            await options.post(
              tx,
              room,
              occurrence
                ? {
                    familiar,
                    monitor: id,
                    occurrence: occurrence.id,
                    title,
                    text,
                    values: occurrence.values,
                    ...(claimed && { picture: claimed }),
                    // As written, `destructive` included: nothing about its
                    // tools is read again.
                    actions: JSON.parse(
                      JSON.stringify(still.actions),
                    ) as Monitor['actions'],
                    at: runtime.now(),
                  }
                : {
                    familiar,
                    monitor: id,
                    silent,
                    title,
                    text: '',
                    values: {},
                    actions: [],
                    at: runtime.now(),
                  },
              occurrence
                ? noticeRequest(id, occurrence.id)
                : `silent:${id}:${silent}`,
            )
          }
          const { proactivity } = still
          return {
            status: 'running',
            checkpoint: {
              phase: 'notify',
              ...(proactivity !== 'quiet' && {
                notification: {
                  title: name,
                  body: notificationBody(
                    occurrence ? `${title}: ${text}` : `${title}: no data`,
                  ),
                },
                proactivity,
                about: occurrence ? 'fired' : 'silent',
              }),
              ...(proactivity === 'follow-up' &&
                occurrence && {
                  followUpAt: runtime.now() + FOLLOW_UP_AFTER_MS,
                }),
              ...(still.creator && { creator: still.creator }),
            },
          }
        }, context)
      },

      notify: async (task, runtime, context) => {
        const { notification, creator, proactivity, about, followUpAt } =
          task.state.checkpoint
        if (options.notify && notification && proactivity && about) {
          await options
            .notify(
              { ...notification, url: '/' },
              { monitorId: task.input.monitor, creator, proactivity, about },
            )
            .catch((error: unknown) => runtime.report(error))
        }
        await runtime.commit(
          () =>
            notification && followUpAt !== undefined
              ? {
                  status: 'sleeping',
                  until: followUpAt,
                  checkpoint: {
                    phase: 'follow-up',
                    notification,
                    ...(creator && { creator }),
                  },
                }
              : finished,
          context,
        )
      },

      // Once, and only while this occurrence still fires and its monitor
      // is still follow-up.
      'follow-up': (task, runtime, context) =>
        runtime.commit(async (tx) => {
          const { familiar, monitor: id } = task.input
          const occurrence =
            'occurrence' in task.input ? task.input.occurrence.id : undefined
          const monitor = (await familiarDoc(tx, Monitors, familiar)).monitors[
            id
          ]
          const state = (await tx.doc(MonitorStates)).states[id]
          const firing =
            state?.status === 'firing' && state.occurrence.id === occurrence
          if (monitor?.proactivity !== 'follow-up' || !firing) {
            return finished
          }
          const { notification, creator } = task.state.checkpoint
          return {
            status: 'running',
            checkpoint: {
              phase: 'notify',
              notification,
              proactivity: 'follow-up',
              about: 'repeat',
              ...(creator && { creator }),
            },
          }
        }, context),
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
  })
}

export type DeliveryTask = ReturnType<typeof createDeliveryTask>

/**
 * Starts `task` delivering `monitor`'s notice of `about`: an occurrence, in
 * its firing commit, or a silence, in the commit that first finds it.
 */
export const startDelivery = (
  tx: Tx,
  task: DeliveryTask,
  monitor: Monitor,
  about: { occurrence: Occurrence } | { silent: number },
) =>
  // Background, so it never keeps the Familiar's chat busy.
  tx.createTask(
    task,
    { familiar: monitor.familiar, monitor: monitor.id, ...about },
    {
      ownership: { kind: 'conversation' },
      conversationId: monitor.familiar,
      background: true,
    },
  )
