import { setTimeout } from 'node:timers/promises'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { MemoryStorage, type SetTimer } from '@earendil-works/pi-durable'
import {
  type FamiliarId,
  type Monitor,
  type NoticeData,
  type WorkspaceOptions,
} from '@familiar-ai/core'
import { createClock } from '../memory-eval/clock.ts'
import { openDaemonWorkspace } from '../workspace.ts'
import { createHome, TOOLS } from './home.ts'
import type { Scenario } from './scenarios.ts'

/**
 * A workspace with a mock home connected, whose clock only a replay moves,
 * and what a replayed timeline showed against what was expected.
 */

const MINUTE = 60_000
/** How often core reads a polled signal. */
const POLL = MINUTE
const START = new Date('2026-12-16T12:00:00').getTime()
export const PERSON = { id: 'sam', name: 'Sam' }
const SERVER = 'home'
const toolName = (tool: string) => `mcp__${SERVER}__${tool}`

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
  scenario: Scenario,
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
  // A poller arms its next read only once the last one has been evaluated,
  // so counting those says when a minute's reads are done.
  let armed = 0
  const setTimer: SetTimer = (fire, delay, more) => {
    if (delay === POLL && !more.background) {
      armed++
    }
    return clock.setTimer(fire, delay, more)
  }
  const storage = new MemoryStorage()
  const { workspace, familiar: familiarId } = await openDaemonWorkspace(
    {
      ...options,
      storage,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      now: clock.now,
      setTimer,
      mcpStdio: home.transport,
    },
    'Familiar',
  )

  try {
    await workspace.mcp.add({
      name: SERVER,
      transport: { type: 'stdio', command: SERVER, args: [] },
    })
    await until('the home to connect', async () =>
      (await workspace.connections.list()).some(
        (connection) =>
          connection.kind === 'mcp' && connection.status.type === 'connected',
      ),
    )
    const familiar = workspace.familiars.get(familiarId)!
    await familiar.setCapabilities({ mcp: [SERVER] })
    const roomFor = async (id: FamiliarId) =>
      (await workspace.rooms.get(await workspace.rooms.dm(id, PERSON.id)))!
    const dm = await roomFor(familiarId)

    const familiars = [familiarId]
    if (scenario.watched) {
      const { by, entity, is } = scenario.watched
      const other = await workspace.familiars.create({ name: by })
      await other.setCapabilities({ mcp: [SERVER] })
      familiars.push(other.id)
      await workspace.familiars.get(other.id)!.monitors.create({
        room: (await roomFor(other.id)).id,
        people: [PERSON.id],
        creator: PERSON,
        signals: {
          state: {
            tool: toolName(TOOLS.state),
            args: { entity_id: entity },
            path: 'state',
          },
        },
        when: { signal: 'state', is },
        notice: { title: home.get(entity).name, text: 'It happened.' },
        proactivity: 'notify',
      })
    }

    const monitorsOf = (id: FamiliarId) =>
      workspace.familiars.get(id)!.monitors.list()

    const delivered = async () => {
      const { items } = await storage.scanTasks(
        { kind: 'familiar.monitors.delivery' },
        1_000,
        undefined,
        BACKGROUND_CONTEXT,
      )
      return items.every((task) => task.state.status === 'terminal')
    }

    /** The notices posted in the DM for something that happened. */
    const occurrences = async () =>
      (await dm.history({ order: 'ascending' }, 200)).items.filter(
        (entry) =>
          entry.kind === 'familiar.notice' &&
          (entry.data as NoticeData).occurrence !== undefined,
      ).length

    /**
     * Plays the scenario's timeline from now, a minute at a time, and
     * returns the minutes at which the Familiar's notices were posted.
     */
    const replay = async () => {
      // One per source each Familiar's monitors poll.
      const pollers = new Set<string>()
      for (const id of familiars) {
        for (const monitor of await monitorsOf(id)) {
          for (const ref of Object.values(monitor.signals)) {
            if ('tool' in ref) {
              pollers.add(`${id} ${ref.tool} ${JSON.stringify(ref.args)}`)
            }
          }
        }
      }
      await until('the first reads', () => armed >= pollers.size)
      const start = clock.now()
      const fired: number[] = []
      let seen = await occurrences()
      for (let minute = 1; minute <= scenario.minutes; minute++) {
        for (const { at, entity, state } of scenario.timeline) {
          if (at === minute) {
            home.set(entity, state)
          }
        }
        const before = armed
        clock.advanceTo(start + minute * MINUTE)
        await until(
          `minute ${minute}'s reads`,
          () => armed >= before + pollers.size,
        )
        await until(`minute ${minute}'s notices`, delivered)
        const count = await occurrences()
        for (; seen < count; seen++) {
          fired.push(minute)
        }
      }
      return fired
    }

    return { home, workspace, familiar, dm, clock, replay }
  } catch (error) {
    await workspace.dismiss()
    throw error
  }
}

/** The entity a monitor's signal reads, or a description of what else it does. */
function entityOf(
  home: ReturnType<typeof createHome>,
  { tool, args, path }: { tool: string; args: object; path: string },
) {
  const given = args as Record<string, unknown>
  if (tool === toolName(TOOLS.state) && path === 'state') {
    return String(given.entity_id)
  }
  const [index, field] = path.split('.')
  if (tool === toolName(TOOLS.live) && field === 'state') {
    return home.live(given)[Number(index)]?.entity_id ?? path
  }
  return `${tool} ${path}`
}

const names = (when: Monitor['when']): string[] =>
  'all' in when
    ? when.all.flatMap(names)
    : 'any' in when
      ? when.any.flatMap(names)
      : 'not' in when
        ? names(when.not)
        : [when.signal]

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
  home: ReturnType<typeof createHome>,
  monitors: readonly Monitor[],
  fired: number[],
  reply?: string,
): Score {
  const failures: string[] = []
  const entities = [
    ...new Set(
      monitors.flatMap((monitor) =>
        names(monitor.when).map((name) => {
          const ref = monitor.signals[name]!
          return 'tool' in ref ? entityOf(home, ref) : `webhook ${ref.source}`
        }),
      ),
    ),
  ]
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
