import {
  defineSignal,
  defineTask,
  type EntryId,
  type Tx,
} from '@earendil-works/pi-durable'
import * as schema from '@earendil-works/pi-schema'
import type { Author } from '../conversation/message.ts'
import { claimImages } from '../images/store.ts'
import type { ImagesApi } from '../images/index.ts'
import type { ImageRef } from '../images/types.ts'
import { fromBase64 } from '../images/prepare.ts'
import type { NotificationContext, Notify } from '../notify.ts'
import { NOTICE_KIND, REPEATS_KIND, type MonitorEntry } from '../rooms/log.ts'
import { dmWith, membersOf, Rooms, type RoomId } from '../rooms/rooms.ts'
import { notificationBody } from '../schedules/task.ts'
import type { ModelChoice } from '../conversation/models.ts'
import { defaultPersona } from '../persona.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import {
  familiarDoc,
  familiarRecord,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import { MonitorStates } from './evaluator.ts'
import {
  endMonitor,
  monitorOf,
  Monitors,
  type Monitor,
  type Occurrence,
  type Run,
} from './monitors.ts'
import type { NoticeInput } from './proactive.ts'

/** Posts to `room` once per request ID, in the commit `tx`. */
export type PostRoom = (
  tx: Tx,
  room: RoomId,
  entry: MonitorEntry,
  requestId: string,
) => Promise<EntryId>

/**
 * What to deliver, started in the commit that stores it: an occurrence, or
 * the silence since `silent` of `monitors`, by ID, on `connection`. Tasks
 * stored before silences were told of together have neither.
 */
type Silent = { silent: number; connection?: string; monitors?: string[] }
type About = { occurrence: Occurrence } | Silent
type DeliveryInput = { familiar: FamiliarId; monitor: string } & About

/** An event's run is over: how many times it came, and when it last did. */
const RunOver = defineSignal({
  name: 'familiar.monitors.run-over',
  version: 1,
  schema: schema.obj({ count: schema.num(), last: schema.num() }),
})
/** A delivery hears of one run: its own. */
const RUN = 'run'

type Told = Extract<NotificationContext, { monitorId: string }>

/** What the host is told, and how proactively. */
type Tell = {
  notification: { title: string; body: string }
  proactivity: Told['proactivity']
  about: Told['about']
}

type DeliveryStep =
  /** A firing's notice, while its words may still be judged. */
  | { phase: 'judge' }
  /** `text`: a judgement turn's words in place of the notice's own. */
  | { phase: 'deliver'; text?: string }
  /**
   * Posted, or with no room to post in: tells the host, then sleeps until
   * the follow-up if it told of a follow-up firing, or until the run is over
   * if it posted an event's notice, else finishes.
   */
  | {
      phase: 'notify'
      /** Undefined for a quiet monitor, which notifies no one. */
      tell?: Tell
      creator?: Author
      /** Where an event's notice went, and so its count. */
      counted?: RoomId
    }
  /** Asleep after a follow-up firing's notice: tells once more, if still due. */
  | { phase: 'follow-up'; tell: Tell; creator?: Author }
  /** Asleep after an event's notice: posts its run's count, if it came again. */
  | { phase: 'count'; room: RoomId }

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
async function noticeRoom(tx: Tx, monitor: Monitor) {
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

/** How long after its notice a follow-up occurrence, still unresolved, is told of again. */
export const FOLLOW_UP_AFTER_MS = 15 * 60_000

/**
 * `input`'s monitor if what's delivered is still due as of `tx`, else
 * undefined. A firing's first notice: while the monitor exists. Its
 * follow-up (`repeat`): while the monitor is follow-up and the occurrence
 * still fires. A silence: see `stillSilent`. Read
 * in the commit that acts on it, so the evaluator never cancels a task.
 */
async function stillDue(tx: Tx, input: DeliveryInput, repeat = false) {
  if ('silent' in input) {
    return (await stillSilent(tx, input))[0]
  }
  const monitor = monitorOf(
    await familiarDoc(tx, Monitors, input.familiar),
    input.monitor,
  )
  if (!monitor) {
    return undefined
  }
  if (!repeat) {
    return monitor
  }
  const states = await tx.doc(MonitorStates)
  const state = states.states[input.monitor]
  return monitor.proactivity === 'follow-up' &&
    state?.status === 'firing' &&
    state.occurrence.id === input.occurrence.id
    ? monitor
    : undefined
}

/**
 * The monitors of a silence that exist and that the evaluator still holds
 * as silent and told of, as of `tx`.
 */
async function stillSilent(tx: Tx, input: DeliveryInput & Silent) {
  const doc = await familiarDoc(tx, Monitors, input.familiar)
  const { silences } = await tx.doc(MonitorStates)
  return (input.monitors ?? [input.monitor]).flatMap((id) => {
    const monitor = monitorOf(doc, id)
    return monitor && silences?.[id]?.told ? [monitor] : []
  })
}

/**
 * One task per occurrence, created by `onFire` in the commit that stores
 * the firing. With context, it saves the wording before posting so later
 * phases can resume without calling the model again. It posts once per
 * occurrence and tells the host unless the monitor is quiet. A follow-up monitor's
 * task then sleeps, and tells once more if, when it wakes, the monitor is
 * still follow-up and this occurrence still fires. `onSilent` starts one
 * for a no-data notice the same way, with no picture and no repeat, naming
 * the monitors still silent. An event's task sleeps until `runsOver`
 * tells it of its run's end, then posts the count to the room its notice
 * went to, whatever became of the monitor. What `stillDue` says is no
 * longer due sends nothing. A crash between notifying and finishing
 * notifies again: better twice than never, as schedules.
 */
export function createDeliveryTask(options: {
  post: PostRoom
  notify: Notify | undefined
  tools: ToolRunsApi
  images: ImagesApi
  /** A firing's words from proactive calls; undefined sends it as written. */
  judge: (input: NoticeInput) => Promise<string | undefined>
  /** What `record`'s memory, and so its judgement turns, runs on. */
  memoryOf: (tx: Tx, record: FamiliarRecord) => Promise<ModelChoice>
  /** A monitor ended with its first notice: the evaluator reads storage again. */
  ended: () => void
}) {
  /** Tells the host, reporting a failure rather than failing the task. */
  const tellHost = async (
    monitor: string,
    tell: Tell,
    creator: Author | undefined,
    report: (error: unknown) => void,
  ) => {
    const { notification, proactivity, about } = tell
    await options
      .notify?.(
        { ...notification, url: '/' },
        { monitorId: monitor, creator, proactivity, about },
      )
      .catch(report)
  }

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
    initial: () => ({ phase: 'judge' }),
    phases: {
      judge: async (task, runtime, context) => {
        const deliver = (text?: string) =>
          ({
            status: 'running',
            checkpoint: { phase: 'deliver', ...(text && { text }) },
          }) as const
        if (!('occurrence' in task.input)) {
          await runtime.commit(() => deliver(), context)
          return
        }
        const { occurrence } = task.input
        let input: NoticeInput | undefined
        await runtime.commit(async (tx) => {
          const monitor = await stillDue(tx, task.input)
          if (!monitor) {
            return finished
          }
          // Nothing to judge it by: as written, with no call.
          if (monitor.context.length === 0) {
            return deliver()
          }
          const record = await familiarRecord(tx, monitor.familiar)
          // A copy: what a commit reads is only readable inside it.
          input = JSON.parse(
            JSON.stringify({
              monitor,
              occurrence,
              name: record.name,
              persona: record.persona ?? defaultPersona,
              memory: await options.memoryOf(tx, record),
            }),
          ) as NoticeInput
          return undefined
        }, context)
        if (!input) {
          return
        }
        const text = await options.judge(input).catch(() => undefined)
        await runtime.commit(() => deliver(text), context)
      },

      deliver: async (task, runtime, context) => {
        const { familiar, monitor: id } = task.input
        const occurrence =
          'occurrence' in task.input ? task.input.occurrence : undefined
        const since = 'silent' in task.input ? task.input.silent : undefined
        const current = (tx: Tx) => stillDue(tx, task.input)
        // A task commit returns its next state, not values, so read into this.
        let monitor: Monitor | undefined
        let ended = false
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
          // Removed, or its silence over, meanwhile: nothing goes.
          const still = await current(tx)
          if (!still) {
            return finished
          }
          const name = (await familiarRecord(tx, familiar)).name
          const claimed = picture
            ? (await claimImages(tx, [picture.id]).catch(() => []))[0]
            : undefined
          const room = await noticeRoom(tx, still)
          // Several silent together go by what they have in common.
          const silent =
            'silent' in task.input ? await stillSilent(tx, task.input) : []
          const affects =
            silent.length > 1 ? silent.map(({ notice }) => notice.title) : []
          const title =
            (affects.length && 'silent' in task.input
              ? task.input.connection
              : undefined) ?? still.notice.title
          const text = task.state.checkpoint.text ?? still.notice.text
          if (room !== undefined) {
            await options.post(
              tx,
              room,
              {
                kind: NOTICE_KIND,
                data: occurrence
                  ? {
                      familiar,
                      monitor: id,
                      occurrence: occurrence.id,
                      title,
                      text,
                      ...(occurrence.subject !== undefined && {
                        subject: occurrence.subject,
                      }),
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
                      monitor: still.id,
                      silent: since,
                      ...(affects.length && { affects }),
                      title,
                      text: '',
                      values: {},
                      actions: [],
                      at: runtime.now(),
                    },
              },
              occurrence
                ? `notice:${id}:${occurrence.id}`
                : `silent:${id}:${since}`,
            )
          }
          // "Tell me when it's done": told, so it ends, with no record.
          if (occurrence && still.ends === 'first') {
            endMonitor(await familiarDoc(tx, Monitors, familiar), id)
            ended = true
          }
          const { proactivity } = still
          return {
            status: 'running',
            checkpoint: {
              phase: 'notify',
              ...(proactivity !== 'quiet' && {
                tell: {
                  notification: {
                    title: name,
                    body: notificationBody(
                      occurrence ? `${title}: ${text}` : `${title}: no data`,
                    ),
                  },
                  proactivity,
                  about: occurrence ? 'fired' : 'silent',
                },
              }),
              ...(still.creator && { creator: still.creator }),
              ...(still.trigger.kind === 'event' &&
                room !== undefined && { counted: room }),
            },
          }
        }, context)
        if (ended) {
          options.ended()
        }
      },

      notify: async (task, runtime, context) => {
        const { tell, creator, counted } = task.state.checkpoint
        if (tell) {
          await tellHost(task.input.monitor, tell, creator, runtime.report)
        }
        // Timed from this notification, so a late one isn't repeated at once.
        await runtime.commit(
          () =>
            tell?.about === 'fired' && tell.proactivity === 'follow-up'
              ? {
                  status: 'sleeping',
                  until: runtime.now() + FOLLOW_UP_AFTER_MS,
                  checkpoint: {
                    phase: 'follow-up',
                    tell,
                    ...(creator && { creator }),
                  },
                }
              : counted !== undefined
                ? {
                    status: 'sleeping',
                    signals: [RunOver.key(RUN)],
                    checkpoint: { phase: 'count', room: counted },
                  }
                : finished,
          context,
        )
      },

      // Once: checked, told, finished. A crash reruns it, checking again.
      'follow-up': async (task, runtime, context) => {
        let due = false
        await runtime.commit(async (tx) => {
          due = (await stillDue(tx, task.input, true)) !== undefined
          return due ? undefined : finished
        }, context)
        if (!due) {
          return
        }
        const { tell, creator } = task.state.checkpoint
        await tellHost(
          task.input.monitor,
          { ...tell, proactivity: 'follow-up', about: 'repeat' },
          creator,
          runtime.report,
        )
        await runtime.commit(() => finished, context)
      },

      count: async (task, runtime, context) => {
        const { familiar, monitor } = task.input
        const { room } = task.state.checkpoint
        const run = await runtime.readSignal(RunOver, RUN, context)
        await runtime.commit(async (tx) => {
          if (
            run?.kind === 'value' &&
            run.value.count > 1 &&
            'occurrence' in task.input
          ) {
            const occurrence = task.input.occurrence.id
            const { count, last } = run.value
            await options.post(
              tx,
              room,
              {
                kind: REPEATS_KIND,
                data: { familiar, monitor, occurrence, count, at: last },
              },
              `repeats:${monitor}:${occurrence}`,
            )
          }
          return finished
        }, context)
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
  })
}

type DeliveryTask = ReturnType<typeof createDeliveryTask>

/**
 * Tells the task delivering each run's notice that the run is over, in the
 * commit that closes them. One whose notice never went out has ended, and
 * hears nothing. All at once, as a commit can't read a task after writing
 * another.
 */
export async function runsOver(tx: Tx, runs: readonly Run[]) {
  await Promise.all(
    runs.map(({ task, count, last }) =>
      tx.signal(task, RunOver, RUN, { count, last }),
    ),
  )
}

/**
 * Starts `task` delivering `about` for `monitor`, in the commit that
 * stores it.
 */
export const startDelivery = (
  tx: Tx,
  task: DeliveryTask,
  monitor: Monitor,
  about: About,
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
