import { defineTask, type EntryId, type Tx } from '@earendil-works/pi-durable'
import type { Author } from '../conversation/message.ts'
import { claimImages } from '../images/store.ts'
import type { ImagesApi } from '../images/index.ts'
import type { ImageRef } from '../images/types.ts'
import { fromBase64 } from '../images/prepare.ts'
import type { Notify } from '../notify.ts'
import type { NoticeData } from '../rooms/log.ts'
import { dmWith, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { notificationBody } from '../schedules/task.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  familiarRecord,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { Monitors, type Monitor, type Occurrence } from './monitors.ts'

/** Posts a notice to `room` once per request ID, in the commit `tx`. */
export type PostNotice = (
  tx: Tx,
  room: RoomId,
  notice: NoticeData,
  requestId: string,
) => Promise<EntryId>

/** One occurrence to deliver: started in the commit that stores its firing. */
type DeliveryInput = {
  familiar: FamiliarId
  monitor: string
  occurrence: Occurrence
}

type DeliveryStep =
  | { phase: 'deliver' }
  /** Posted, or with no room to post in: tells the host, then finishes. */
  | {
      phase: 'notify'
      /** Undefined for a quiet monitor, which notifies no one. */
      notification?: { title: string; body: string }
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

/**
 * One task per occurrence, created by `onFire` in the commit that stores
 * the firing, so it starts with the firing or not at all. It posts the
 * notice as written to the monitor's room, keyed by monitor and occurrence,
 * then tells the host, unless the monitor is quiet. A monitor removed
 * before it's delivered sends nothing. A crash between notifying and
 * finishing notifies again: better twice than never, as schedules.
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

  /** Which of `monitor`'s actions' tools say they're destructive, now. */
  const destructive = async (monitor: Monitor) => {
    if (monitor.actions.length === 0) {
      return new Set<string>()
    }
    const tools = await options.tools.list(monitor.familiar)
    return new Set(
      tools
        .filter((tool) => tool.annotations?.destructiveHint === true)
        .map((tool) => tool.name),
    )
  }

  return defineTask<DeliveryInput, DeliveryStep, null>({
    name: DELIVERY_TASK,
    version: 1,
    initial: () => ({ phase: 'deliver' }),
    phases: {
      deliver: async (task, runtime, context) => {
        const { familiar, monitor: id, occurrence } = task.input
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
        // Outside a commit, as they call tools; a rerun takes them again.
        const picture: ImageRef | undefined = await takePicture(monitor).catch(
          () => undefined,
        )
        const dangerous = await destructive(monitor).catch(
          () => new Set<string>(),
        )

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
              {
                familiar,
                monitor: id,
                occurrence: occurrence.id,
                title,
                text,
                values: occurrence.values,
                ...(claimed && { picture: claimed }),
                actions: still.actions.map((action) => ({
                  ...action,
                  ...(dangerous.has(action.tool) && {
                    destructive: true as const,
                  }),
                })),
                at: runtime.now(),
              },
              noticeRequest(id, occurrence.id),
            )
          }
          return {
            status: 'running',
            checkpoint: {
              phase: 'notify',
              ...(still.proactivity !== 'quiet' && {
                notification: {
                  title: name,
                  body: notificationBody(`${title}: ${text}`),
                },
              }),
              ...(still.creator && { creator: still.creator }),
            },
          }
        }, context)
      },

      notify: async (task, runtime, context) => {
        const { notification, creator } = task.state.checkpoint
        if (options.notify && notification) {
          await options
            .notify(
              { ...notification, url: '/' },
              { monitorId: task.input.monitor, creator },
            )
            .catch((error: unknown) => runtime.report(error))
        }
        await runtime.commit(() => finished, context)
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
  })
}

export type DeliveryTask = ReturnType<typeof createDeliveryTask>

/** Starts `task` delivering `occurrence` of `monitor`, in the firing commit. */
export const startDelivery = (
  tx: Tx,
  task: DeliveryTask,
  monitor: Monitor,
  occurrence: Occurrence,
) =>
  // Background, so it never keeps the Familiar's chat busy.
  tx.createTask(
    task,
    { familiar: monitor.familiar, monitor: monitor.id, occurrence },
    {
      ownership: { kind: 'conversation' },
      conversationId: monitor.familiar,
      background: true,
    },
  )
