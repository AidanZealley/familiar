import { setTimeout } from 'node:timers/promises'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { MemoryStorage } from '@earendil-works/pi-durable'
import {
  type Condition,
  type FamiliarId,
  type Monitor,
  type NoticeData,
  type WorkspaceOptions,
} from '@familiar-ai/core'
import { createClock } from '../memory-eval/clock.ts'
import { openDaemonWorkspace } from '../workspace.ts'
import { connectHome, createHome } from './home.ts'
import type { Scenario } from './scenarios.ts'

/**
 * A workspace with a mock home connected, whose clock only a replay moves,
 * and what a replayed timeline showed against what was expected.
 */

const MINUTE = 60_000
const START = new Date('2026-12-16T12:00:00').getTime()
export const PERSON = { id: 'sam', name: 'Sam' }

/** Waits, in real time, for work the replay set off. */
async function until(what: string, done: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 30_000
  while (!(await done())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}.`)
    }
    await setTimeout(5)
  }
}

export async function openHomeWorkspace(
  /** A timeline to replay is optional: eval 4 only converses. */
  scenario: Pick<Scenario, 'initial' | 'watched'> &
    Partial<Pick<Scenario, 'timeline' | 'minutes'>>,
  options: Pick<
    WorkspaceOptions,
    'models' | 'chatModel' | 'modelChoices' | 'memoryModel' | 'onReport'
  >,
) {
  const home = createHome()
  for (const [entity, state] of Object.entries(scenario.initial ?? {})) {
    home.set(entity, state)
  }
  const clock = createClock(START)
  const storage = new MemoryStorage()
  const { workspace, familiar: familiarId } = await openDaemonWorkspace(
    {
      ...options,
      storage,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      now: clock.now,
      setTimer: clock.setTimer,
      mcpStdio: home.transport,
    },
    'Familiar',
  )

  try {
    const familiar = workspace.familiars.get(familiarId)!
    const other =
      scenario.watched &&
      (await workspace.familiars.create({ name: scenario.watched.by }))
    const { webhook, send } = await connectHome(workspace, home, [
      familiarId,
      ...(other ? [other.id] : []),
    ])
    const roomFor = async (id: FamiliarId) =>
      (await workspace.rooms.get(await workspace.rooms.dm(id, PERSON.id)))!
    const dm = await roomFor(familiarId)

    /** A monitor written by hand: `by` watches `entity` for `is`. */
    const watch = async (
      entity: string,
      is: string,
      { title = home.get(entity).name, seconds = 0, by = familiarId } = {},
    ) =>
      (
        await workspace.familiars.get(by)!.monitors.create({
          room: (await roomFor(by)).id,
          people: [PERSON.id],
          creator: PERSON,
          signals: { state: { webhook, subject: entity, path: 'state' } },
          trigger: {
            kind: 'state',
            when: { signal: 'state', is },
            ...(seconds && { for: seconds * 1000 }),
          },
          notice: { title, text: 'It happened.' },
          proactivity: 'notify',
        })
      ).monitor
    if (scenario.watched && other) {
      const { entity, is } = scenario.watched
      await watch(entity, is, { by: other.id })
    }

    const delivered = async () => {
      const { items } = await storage.scanTasks(
        { kind: 'familiar.monitors.delivery' },
        1_000,
        undefined,
        BACKGROUND_CONTEXT,
      )
      // Asleep, it has posted its notice and waits to follow up or count.
      return items.every(({ state }) =>
        ['terminal', 'sleeping'].includes(state.status),
      )
    }

    /**
     * The notices posted in the DM for something that happened, once all
     * that's due so far are.
     */
    const occurrences = async () => {
      await workspace.monitors.settled()
      await until('notices', delivered)
      return (await dm.history({ order: 'ascending' }, 200)).items.filter(
        (entry) =>
          entry.kind === 'familiar.notice' &&
          (entry.data as NoticeData).occurrence !== undefined,
      ).length
    }

    /**
     * Plays the scenario's timeline from now, a minute at a time, and
     * returns the minutes at which the Familiar's notices were posted.
     */
    const replay = async () => {
      const start = clock.now()
      const fired: number[] = []
      // From none, so a monitor that fired as it was made is minute 0's.
      let seen = 0
      /** Sends what changed in the home, then notes the notices it brought. */
      const settle = async () => {
        await send()
        const count = await occurrences()
        for (; seen < count; seen++) {
          fired.push(Math.round((clock.now() - start) / MINUTE))
        }
      }
      await settle()
      const { minutes = 0, timeline = [] } = scenario
      for (let minute = 1; minute <= minutes; minute++) {
        // First, so a window that ends now does so before this minute's changes.
        clock.advanceTo(start + minute * MINUTE)
        for (const { at, entity, state } of timeline) {
          if (at === minute) {
            home.set(entity, state)
          }
        }
        await settle()
      }
      return fired
    }

    return {
      workspace,
      familiar,
      dm,
      clock,
      home,
      send,
      watch,
      replay,
      occurrences,
    }
  } catch (error) {
    await workspace.dismiss()
    throw error
  }
}

const names = (when: Condition): string[] =>
  'all' in when
    ? when.all.flatMap(names)
    : 'any' in when
      ? when.any.flatMap(names)
      : 'not' in when
        ? names(when.not)
        : [when.signal]

/** The entities `monitors` fire on: the home's webhook has each as a subject. */
export const entitiesOf = (monitors: readonly Monitor[]) => [
  ...new Set(
    monitors.flatMap(({ trigger, signals }) => {
      const condition = trigger.kind === 'state' ? trigger.when : trigger.match
      const heard = trigger.kind === 'event' ? trigger.on.subject : undefined
      const read = (condition ? names(condition) : []).map((name) => {
        const ref = signals[name]!
        return 'subject' in ref ? ref.subject : undefined
      })
      return [heard, ...read].filter((entity) => entity !== undefined)
    }),
  ),
]

export type Score = {
  passed: boolean
  /** Whether it made a monitor, and should have. */
  created: boolean
  /** The entities its conditions read. */
  entities: string[]
  rightEntity: boolean
  /** The minutes notices were posted. */
  fired: number[]
  failures: string[]
}

export function score(
  scenario: Scenario,
  monitors: readonly Monitor[],
  fired: number[],
  reply?: string,
): Score {
  const failures: string[] = []
  const entities = entitiesOf(monitors)
  const expected = scenario.entities ?? []
  const rightEntity =
    entities.length === expected.length &&
    expected.every((entity) => entities.includes(entity))
  const windows = scenario.fires ?? []

  if (scenario.decline) {
    if (monitors.length) {
      failures.push(`made a monitor on ${entities.join(', ')}`)
    }
    for (const word of scenario.decline.reply ?? []) {
      if (
        reply !== undefined &&
        !reply.toLowerCase().includes(word.toLowerCase())
      ) {
        failures.push(`reply lacks "${word}"`)
      }
    }
  } else if (!monitors.length) {
    failures.push('made no monitor')
  } else if (!rightEntity) {
    failures.push(
      `reads ${entities.join(', ')}, not only ${expected.join(', ')}`,
    )
  }
  for (const { from, to } of windows) {
    if (!fired.some((minute) => minute >= from && minute <= to)) {
      failures.push(`no notice between minutes ${from} and ${to}`)
    }
  }
  const wrong = fired.filter(
    (minute) => !windows.some(({ from, to }) => minute >= from && minute <= to),
  )
  if (wrong.length) {
    failures.push(`notice at minute ${wrong.join(', ')}, when none was due`)
  }
  return {
    passed: !failures.length,
    created: monitors.length > 0,
    entities,
    rightEntity,
    fired,
    failures,
  }
}
