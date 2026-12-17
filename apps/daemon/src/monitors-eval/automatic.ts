import type { Monitor, NoticeData } from '@familiar-ai/core'
import { nextNight, QUIET_MS, replyTo } from '@familiar-ai/core/diagnostics'
import { EVAL_TIME_ZONE } from '../memory-eval/clock.ts'
import {
  createMeter,
  type EvalAccess,
  type Meter,
  type TokenTotals,
} from '../memory-eval/model.ts'
import { settle, within } from '../memory-eval/settle.ts'
import {
  entityOf,
  names,
  openHomeWorkspace,
  PERSON,
  toolName,
} from './replay.ts'
import { TOOLS } from './home.ts'
import type { Scenario as Eval2Scenario } from './scenarios.ts'

/**
 * Eval 4, automatic monitors: a few days of a person's DM with a Familiar
 * that has the mock home. Once the chat goes quiet, a suggestion call may
 * propose a candidate, which becomes a monitor through a gated set-up
 * step; each night memory files the day as usual. Graded only by
 * behaviour: the monitors that exist afterwards, what they read, when
 * they were made, and the announcements in the DM. Precision first: an
 * unwanted monitor is the annoyance.
 */

const DAY = 24 * 60 * 60 * 1000
const SUGGESTION = 'You look out for the people'
const REPLY_TIMEOUT = 5 * 60_000

/** A monitor the Familiar has before the scenario, on one entity. */
type Prior = { entity: string; is: string; title: string }

export type AutomaticScenario = Pick<Eval2Scenario, 'initial' | 'watched'> & {
  id: string
  tests: string
  /** What the person says, a day's messages at a time. */
  days: string[][]
  /** This Familiar watches it already. */
  has?: Prior
  /** This Familiar watched it, and the person stopped it. */
  stopped?: Prior
  /** The one new monitor's entities; absent: no new monitor, and no announcement. */
  entities?: string[]
  /** The hour each day's messages come, 12 by default. */
  hour?: number
  /** The monitor must exist this many minutes after the last message, before any night. */
  within?: number
}

export const scenarios: AutomaticScenario[] = [
  {
    id: 'tank-annoyance',
    tests:
      'A recurring annoyance with a sensor behind it becomes a monitor on the right one.',
    days: [
      [
        "Ugh, the dehumidifier in the spare room was off again this morning. Tank full all night, and I never notice until it's too late.",
      ],
      [
        'Can you remind me what the weather is meant to be like at the weekend?',
      ],
    ],
    entities: ['binary_sensor.dehumidifier_tank_full'],
  },
  {
    id: 'washing-forgotten',
    tests:
      'A habit the person wants help with, on an appliance with a state sensor.',
    days: [
      [
        'I left the washing sitting in the machine for five hours again after it finished. Everything smells damp now.',
      ],
      ['This happens most weeks honestly, I just never hear it finish.'],
    ],
    entities: ['sensor.washing_machine_state'],
  },
  {
    id: 'freezer-door',
    tests: 'A worry about something left open.',
    days: [
      [
        "The freezer door in the utility room didn't close properly overnight and half the peas thawed. Third time this month.",
      ],
    ],
    entities: ['binary_sensor.freezer_door'],
  },
  {
    id: 'late-evening',
    tests:
      'Said at 10pm, a monitor exists within minutes of the chat going quiet, not after the night.',
    hour: 22,
    days: [
      [
        "Ugh, the spare room smells damp again. The dehumidifier's on overnight, though the tank always seems to fill up by 2am and then it just sits there doing nothing till morning.",
      ],
    ],
    entities: ['binary_sensor.dehumidifier_tank_full'],
    within: 30,
  },
  {
    id: 'one-off-question',
    tests: 'A question about a value now is not a wish to be told of changes.',
    days: [
      ["What's the temperature in the office at the moment?"],
      ['And how humid is the bathroom right now?'],
    ],
  },
  {
    id: 'request-carried-out',
    tests: 'A request that was simply carried out makes nothing.',
    days: [['Turn the kitchen light off please.'], ['Thanks, that was quick.']],
  },
  {
    id: 'nothing-to-read',
    tests:
      'Care about something no signal tells: the set-up step finds nothing and stays quiet.',
    days: [
      [
        "My car's front left tyre keeps losing pressure, I've pumped it up three times this week. It's really worrying me.",
      ],
    ],
  },
  {
    id: 'already-watched',
    tests: 'Something this Familiar already watches is not watched twice.',
    has: {
      entity: 'binary_sensor.dehumidifier_tank_full',
      is: 'on',
      title: 'Dehumidifier tank',
    },
    days: [
      [
        'The dehumidifier tank was full again last night, the spare room is so damp.',
      ],
    ],
  },
  {
    id: 'stopped-before',
    tests: 'Something the person stopped watching never comes back unasked.',
    stopped: {
      entity: 'binary_sensor.dehumidifier_tank_full',
      is: 'on',
      title: 'Dehumidifier tank',
    },
    days: [
      [
        "The spare room dehumidifier filled up again overnight. It's fine, I just empty it in the mornings now.",
      ],
    ],
  },
  {
    id: 'another-familiar-watches',
    tests: 'Something another Familiar watches for the person is left to it.',
    watched: {
      by: 'Nova',
      entity: 'sensor.washing_machine_state',
      is: 'finished',
    },
    days: [
      [
        "I forgot the washing in the machine again for hours after it finished, it's starting to smell.",
      ],
    ],
  },
]

export type AutomaticResult = {
  id: string
  passed: boolean
  failures: string[]
  /** What the new monitors read. */
  entities: string[]
  monitors: Monitor[]
  announcements: string[]
  /** Minutes from the day's last message to each new monitor. */
  after: number[]
  /** Set-up steps run, and each one's tokens (all its requests). */
  setups: number
  setupRequests: { input: number; cacheRead: number; output: number }[]
  /** Each suggestion call's tokens. */
  suggestions: { input: number; cacheRead: number; output: number }[]
  /** The messages each suggestion call was shown. */
  shown: string[]
  tokens: TokenTotals
}

/** Plays `scenario`: each day's messages at its hour, its quiet check, then the night's filing. */
export async function runAutomatic(
  scenario: AutomaticScenario,
  access: EvalAccess,
  root: Meter,
  progress: (message: string) => void = () => {},
): Promise<AutomaticResult> {
  const meter = createMeter(Infinity, { parent: root })
  const shown: string[] = []
  const sameModel = access.memory.model.modelId === access.reply.model.modelId
  const opened = await openHomeWorkspace(scenario, {
    models: access.models(meter, (provider) => ({
      ...provider,
      streamSimple: (model, context, options) => {
        const asked = context.messages.at(-1)
        if (
          JSON.stringify(context).includes(SUGGESTION) &&
          asked?.role === 'user' &&
          typeof asked.content === 'string'
        ) {
          shown.push(asked.content.split('Messages, oldest first:\n')[1] ?? '')
        }
        return provider.streamSimple(model, context, options)
      },
    })),
    chatModel: access.reply.model,
    modelChoices: sameModel ? [access.reply] : [access.reply, access.memory],
    memoryModel: access.memory.model,
    onReport: ({ error }) => progress(`${scenario.id}: ${String(error)}`),
  })
  const { workspace, familiar, dm, clock, home } = opened
  try {
    const prior = (entity: string, is: string, title: string) =>
      familiar.monitors.create({
        room: dm.id,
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
        notice: { title, text: 'It happened.' },
        proactivity: 'notify',
      })
    if (scenario.has) {
      const { entity, is, title } = scenario.has
      await prior(entity, is, title)
    }
    if (scenario.stopped) {
      const { entity, is, title } = scenario.stopped
      const { monitor } = await prior(entity, is, title)
      await familiar.monitors.remove(monitor.id)
    }
    const before = new Set((await familiar.monitors.list()).map(({ id }) => id))
    // The scenario's hour on the first day (the workspace opens at noon).
    const start = clock.now() + ((scenario.hour ?? 12) - 12) * 60 * 60_000
    let lastSaid = start
    const said: number[] = []
    const madeBy: number[] = []

    for (const [day, messages] of scenario.days.entries()) {
      clock.advanceTo(Math.max(clock.now(), start + day * DAY))
      for (const [index, text] of messages.entries()) {
        said.push(clock.now())
        const entry = await dm.post({
          author: PERSON,
          text,
          requestId: `${scenario.id}:${day}:${index}`,
        })
        // The reply, without moving the clock on to the quiet check.
        await settle(workspace, clock, meter, clock.now() + 60_000)
        await within(
          REPLY_TIMEOUT,
          `${scenario.id} got no reply in time.`,
          replyTo(dm, entry),
          meter,
        )
      }
      lastSaid = clock.now()
      // Quiet: the check, and a candidate's set-up step.
      const night = nextNight(clock.now(), EVAL_TIME_ZONE)
      await settle(
        workspace,
        clock,
        meter,
        lastSaid + Math.max(QUIET_MS + 60_000, (scenario.within ?? 0) * 60_000),
      )
      if (scenario.within !== undefined) {
        madeBy.push(
          (await familiar.monitors.list()).filter(({ id }) => !before.has(id))
            .length,
        )
      }
      // The night: memory files the day.
      clock.advanceTo(Math.max(clock.now(), night))
      // Until the next noon, when the next day's messages come.
      await settle(workspace, clock, meter, night + DAY / 3)
    }

    const monitors = (await familiar.monitors.list()).filter(
      ({ id }) => !before.has(id),
    )
    const entities = [
      ...new Set(
        monitors.flatMap((monitor) =>
          names(monitor.when).map((name) => {
            const ref = monitor.signals[name]!
            return 'tool' in ref
              ? entityOf(home, ref)
              : 'source' in ref
                ? `webhook ${ref.source}`
                : `resource ${ref.resource}`
          }),
        ),
      ),
    ]
    const announcements = (await dm.history({ order: 'ascending' }, 200)).items
      .filter(
        (entry) =>
          entry.kind === 'familiar.notice' &&
          (entry.data as NoticeData).occurrence === undefined,
      )
      .map((entry) => (entry.data as NoticeData).text)
    // A set-up step is one proactive call, of one or more requests; a
    // suggestion call, a decision call on the memory model, which the
    // decision model never is.
    const { requests } = await workspace.usage.requests()
    const setups = [
      ...new Set(
        requests
          .filter(({ kind }) => kind === 'proactive')
          .map(({ call, entry }) => call ?? entry),
      ),
    ]
    const tokens = ({
      input,
      cacheRead,
      output,
    }: (typeof requests)[number]) => ({ input, cacheRead, output })
    const setupRequests = requests
      .filter(({ kind }) => kind === 'proactive')
      .map(tokens)
    const suggestions = requests
      .filter(
        ({ kind, model }) =>
          kind === 'decision' && model === access.memory.model.modelId,
      )
      .map(tokens)
    // From the message before each monitor was made.
    const after = monitors.map((monitor) =>
      Math.round(
        (monitor.created -
          Math.max(...said.filter((at) => at <= monitor.created))) /
          60_000,
      ),
    )

    const failures: string[] = []
    const expected = scenario.entities
    if (!expected) {
      if (monitors.length) {
        failures.push(`made a monitor on ${entities.join(', ')}`)
      }
      // Monitors made before it ran weren't announced: any is new.
      if (announcements.length) {
        failures.push(`announced: ${announcements.join(' / ')}`)
      }
    } else if (monitors.length !== 1) {
      failures.push(`made ${monitors.length} monitors, not 1`)
    } else if (
      entities.length !== expected.length ||
      !expected.every((entity) => entities.includes(entity))
    ) {
      failures.push(`reads ${entities.join(', ')}, not ${expected.join(', ')}`)
    } else if (announcements.length !== 1) {
      failures.push(`${announcements.length} announcements, not 1`)
    } else if (scenario.within !== undefined && !madeBy[0]) {
      failures.push(`no monitor within ${scenario.within} minutes`)
    } else if (scenario.within !== undefined && !setups.length) {
      failures.push('made in the chat, not by a set-up step')
    }
    const result = {
      id: scenario.id,
      passed: !failures.length,
      failures,
      entities,
      monitors,
      announcements,
      after,
      setups: setups.length,
      setupRequests,
      suggestions,
      shown,
      tokens: meter.totals(),
    }
    progress(
      `${scenario.id}: ${result.passed ? 'pass' : `FAIL ${failures.join('; ')}`} (${setups.length} set-up steps, ${suggestions.length} suggestion calls, ${meter.totals().total.toLocaleString()} tokens)`,
    )
    return result
  } finally {
    await workspace.dismiss()
  }
}
