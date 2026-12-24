import * as schema from '@earendil-works/pi-schema'

import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi, Tx } from '@earendil-works/pi-durable'
import type { InRoom } from '../conversation/message.ts'
import { callInput, defineTool, familiar } from '../tools.ts'
import {
  familiarDoc,
  familiarFor,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { weekdayMinute } from '../time.ts'
import {
  addSchedule,
  cancelSchedule,
  Schedules,
  updateSchedule,
  upcoming,
  type Schedule,
  type SchedulesState,
} from './schedules.ts'
import { startSchedule, type ScheduleTask } from './task.ts'

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

/** A schedule as the model reads it: what, and when, in Familiar's time zone. */
function describe(schedule: Schedule, timeZone: string) {
  const when = upcoming(schedule, 3, timeZone)
    .map((at) => weekdayMinute(at, timeZone))
    .join(', ')
  const paused = schedule.paused ? ' (paused by the owner)' : ''
  return schedule.repeat === undefined
    ? `${schedule.id}: at ${when}${paused}: ${schedule.prompt}`
    : `${schedule.id}: ${schedule.repeat}, next ${when}${paused}: ${schedule.prompt}`
}

/** Schedule objects expire at commit, so only return formatted text. */
const withSchedules = (
  api: ToolExecutionApi,
  context: Context,
  use: (
    schedules: SchedulesState,
    familiar: FamiliarId,
    tx: Tx,
  ) => string | Promise<string>,
) =>
  api.commit(async (tx) => {
    const owner = await familiarFor(tx, api.conversationId)
    return use(await familiarDoc(tx, Schedules, owner), owner, tx)
  }, context)

/** schedule, list_schedules, update_schedule and cancel_schedule. */
export function scheduleTools(
  task: ScheduleTask,
  timeZone: string,
  maxSchedules: number,
) {
  const schedule = defineTool({
    name: 'schedule',
    description:
      'Run a prompt in this conversation at a local time, once or repeating; your reply is sent to the owner\'s devices as a notification, unless you stay quiet. Use it for reminders and for anything to do later or regularly. Write the prompt as an instruction to your future self, e.g. "Remind Aidan to call Mum", not as the reminder\'s text. To change a schedule, use update_schedule.',
    parameters: schema.obj({
      prompt: schema.str({
        description: 'What to do when it is due, as an instruction to yourself',
      }),
      at: schema.opt(
        schema.str({
          description: 'Once, at this local time: YYYY-MM-DD HH:MM',
        }),
      ),
      repeat: schema.opt(
        schema.str({
          description:
            'Repeating, as five-field cron (minute hour day-of-month month day-of-week) in local time, e.g. 0 7 * * 1-5 for 07:00 on weekdays. Runs at most hourly; closer times are skipped.',
        }),
      ),
    }),
    // The schedule's ID is this call's, so a rerun finds what it made.
    replay: 'safe',
    execute: async (args, api, context) => {
      const id = `s${api.taskId}`
      const creator = await familiar(context).author()
      const created = await withSchedules(
        api,
        context,
        async (schedules, owner, tx) => {
          if (schedules[id]) {
            return describe(schedules[id], timeZone)
          }
          // Destinations are data: it runs in the room this call's input
          // came from, if any.
          const room = ((await callInput(tx, api.taskId))?.data as InRoom)?.room
          const added = addSchedule(
            schedules,
            { id, ...args, creator, ...(room !== undefined && { room }) },
            api.now(),
            timeZone,
            maxSchedules,
          )
          await startSchedule(tx, task, owner, id)
          return describe(added, timeZone)
        },
      )
      return text(`Scheduled ${created}`)
    },
  })

  const listSchedules = defineTool({
    name: 'list_schedules',
    description:
      'Every schedule (reminders included) with its ID, when it next runs and its prompt.',
    parameters: schema.obj({}),
    replay: 'safe',
    execute: async (_args, api, context) => {
      const result = await withSchedules(
        api,
        context,
        (schedules) =>
          Object.values(schedules)
            .sort((a, b) => a.next - b.next)
            .map((schedule) => describe(schedule, timeZone))
            .join('\n') || 'No schedules.',
      )
      return text(result)
    },
  })

  const update = defineTool({
    name: 'update_schedule',
    description:
      'Change a schedule by its ID: its prompt, or when it runs. When someone gives feedback about a recurring job ("include the links", "skip the weather"), put it into that job\'s prompt here rather than remembering it.',
    parameters: schema.obj({
      id: schema.str(),
      prompt: schema.opt(
        schema.str({
          description: 'The whole new prompt, as an instruction to yourself',
        }),
      ),
      at: schema.opt(
        schema.str({
          description: 'Once, at this local time instead: YYYY-MM-DD HH:MM',
        }),
      ),
      repeat: schema.opt(
        schema.str({
          description: 'Repeating instead, as five-field cron in local time',
        }),
      ),
    }),
    // A new time's schedule takes this call's ID, so a rerun finds what it made.
    replay: 'safe',
    execute: async ({ id, ...change }, api, context) => {
      const newId = `s${api.taskId}`
      const updated = await withSchedules(
        api,
        context,
        async (schedules, owner, tx) => {
          if (schedules[newId]) {
            return describe(schedules[newId], timeZone)
          }
          const schedule = updateSchedule(
            schedules,
            id,
            change,
            newId,
            api.now(),
            timeZone,
          )
          if (schedule.id === newId) {
            await startSchedule(tx, task, owner, newId)
          }
          return describe(schedule, timeZone)
        },
      )
      return text(`Updated: ${updated}`)
    },
  })

  const cancel = defineTool({
    name: 'cancel_schedule',
    description: 'Cancel a schedule or reminder by its ID.',
    parameters: schema.obj({ id: schema.str() }),
    replay: 'safe',
    execute: async ({ id }, api, context) => {
      const result = await withSchedules(api, context, (schedules) => {
        cancelSchedule(schedules, id)
        return `Cancelled ${id}`
      })
      return text(result)
    },
  })

  return [schedule, listSchedules, update, cancel]
}
