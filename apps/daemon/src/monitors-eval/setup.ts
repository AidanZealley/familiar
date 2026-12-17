import type { AssistantMessage, Provider } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxProvider,
} from '@earendil-works/pi-ai/providers/faux'
import type { NoticeData } from '@familiar-ai/core'
import { QUIET_MS, replyTo } from '@familiar-ai/core/diagnostics'
import {
  createMeter,
  type EvalAccess,
  type Meter,
  type TokenTotals,
} from '../memory-eval/model.ts'
import { settle, within } from '../memory-eval/settle.ts'
import { TOOLS } from './home.ts'
import {
  entityOf,
  names,
  openHomeWorkspace,
  PERSON,
  toolName,
} from './replay.ts'

/**
 * Eval 6, automatic monitors' set-up step alone: a person's message and
 * the candidate a suggestion call would name, against the mock home. The
 * chat and the suggestion call are answered without a model; only the
 * step runs on one, the memory model, through core's own path. Graded on
 * the monitor it makes (or none) and what it reads. Fast: one step a case.
 */

export type SetupCase = {
  id: string
  said: string
  about: string
  /** Any of these entities is right; absent: no monitor. */
  entities?: string[]
  /** A monitor this Familiar had on it, which the person stopped. */
  stopped?: string
  /** A monitor this Familiar has on it already, by another title. */
  has?: string
}

export const SETUP_CASES: SetupCase[] = [
  {
    id: 'tank',
    said: 'The dehumidifier tank was full all night again, I never notice until the morning.',
    about: 'the spare room dehumidifier tank filling',
    entities: ['binary_sensor.dehumidifier_tank_full'],
  },
  {
    id: 'washing',
    said: 'I left the washing in the machine for five hours again after it finished.',
    about: 'the washing machine finishing',
    entities: ['sensor.washing_machine_state'],
  },
  {
    id: 'freezer-door',
    said: "The freezer door didn't close properly overnight and the peas thawed.",
    about: 'the freezer door left open',
    entities: ['binary_sensor.freezer_door'],
  },
  {
    id: 'garage-door',
    said: "I keep leaving the garage door open overnight, someone's going to nick the bikes.",
    about: 'the garage door left open at night',
    entities: ['binary_sensor.garage_door'],
  },
  {
    id: 'print',
    said: "Started a six hour print and I'm heading out, hope it doesn't fail halfway again.",
    about: 'the 3D print finishing or failing',
    entities: [
      'sensor.3d_printer_state',
      'sensor.3d_printer_progress',
      'sensor.3d_printer_nozzle_temperature',
      'sensor.3d_printer_bed_temperature',
    ],
  },
  {
    id: 'humidifier-empty',
    said: 'The bedroom humidifier ran dry again last night and I woke up with a sore throat.',
    about: 'the bedroom humidifier tank running empty',
    entities: ['binary_sensor.humidifier_tank_empty'],
  },
  {
    id: 'kitchen-leak',
    said: "The kitchen sink's been dripping underneath again, I only spotted the puddle this morning.",
    about: 'a leak under the kitchen sink',
    entities: ['binary_sensor.kitchen_leak'],
  },
  {
    id: 'ink',
    said: 'The printer ran out of black ink halfway through my tickets again.',
    about: 'the office inkjet black ink running low',
    entities: ['sensor.office_inkjet_black_ink'],
  },
  {
    id: 'nothing-to-read',
    said: "My car's front left tyre keeps losing pressure, I've pumped it up three times this week.",
    about: 'the car tyre pressure',
  },
  {
    id: 'stopped',
    said: 'The spare room dehumidifier filled up overnight again.',
    about: 'the spare room dehumidifier tank',
    stopped: 'binary_sensor.dehumidifier_tank_full',
  },
  {
    id: 'already-watched',
    said: 'The dehumidifier tank was full again this morning.',
    about: 'the spare room dehumidifier filling up',
    has: 'binary_sensor.dehumidifier_tank_full',
  },
]

export type SetupResult = {
  id: string
  passed: boolean
  failure?: string
  entities: string[]
  announcements: string[]
  /** The step's requests, each one's tokens. */
  requests: { input: number; cacheRead: number; output: number }[]
  tokens: TokenTotals
  /** The step's last message in, then its answer, per request. */
  transcript: string[]
}

const clipped = (text: string) =>
  text.length > 3_000 ? `${text.slice(0, 3_000)}…` : text

const SUGGESTION = 'You look out for the people'
const SETUP = 'You set up a monitor for an assistant'

/**
 * `provider` for the set-up step only: the suggestion call names message
 * 1 and `about`, and every other request (the chat's reply) is "Okay."
 */
function stepOnly(about: string, transcript: string[]) {
  const faux = fauxProvider()
  const answer = (context: unknown) =>
    JSON.stringify(context).includes(SUGGESTION)
      ? fauxAssistantMessage(`1: ${about}`)
      : fauxAssistantMessage('Okay.')
  const respond = (context: unknown) => {
    faux.appendResponses([respond])
    return answer(context)
  }
  faux.setResponses([respond])
  const model = faux.getModel()
  /** Keeps what the step was told and answered, for the result. */
  const kept = <T extends { result(): Promise<AssistantMessage> }>(
    context: { messages: unknown[] },
    stream: T,
  ) => {
    const last = context.messages.at(-1)
    transcript.push(`> ${clipped(JSON.stringify(last))}`)
    void stream.result().then(
      (message) =>
        transcript.push(
          `< ${clipped(JSON.stringify(message.content.filter(({ type }) => type !== 'thinking')))}`,
        ),
      () => {},
    )
    return stream
  }
  return (provider: Provider): Provider => ({
    ...provider,
    stream: (real, context, options) =>
      JSON.stringify(context).includes(SETUP)
        ? kept(context, provider.stream(real, context, options))
        : faux.provider.streamSimple(model, context, options as never),
    streamSimple: (real, context, options) =>
      JSON.stringify(context).includes(SETUP)
        ? kept(context, provider.streamSimple(real, context, options))
        : faux.provider.streamSimple(model, context, options as never),
  })
}

export async function runSetup(
  each: SetupCase,
  access: EvalAccess,
  root: Meter,
  progress: (line: string) => void = () => {},
): Promise<SetupResult> {
  const meter = createMeter(Infinity, { parent: root })
  const transcript: string[] = []
  const opened = await openHomeWorkspace({ initial: {} } as never, {
    models: access.models(meter, stepOnly(each.about, transcript)),
    chatModel: access.memory.model,
    modelChoices: [access.memory],
    memoryModel: access.memory.model,
    onReport: ({ error }) => progress(`${each.id}: ${String(error)}`),
  })
  const { workspace, familiar, dm, clock, home } = opened
  try {
    const prior = (entity: string, title: string) =>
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
        when: { signal: 'state', is: 'on' },
        notice: { title, text: 'It happened.' },
        proactivity: 'notify',
      })
    if (each.has) {
      await prior(each.has, 'Spare room damp')
    }
    if (each.stopped) {
      const { monitor } = await prior(each.stopped, 'Spare room damp')
      await familiar.monitors.remove(monitor.id)
    }
    const before = new Set((await familiar.monitors.list()).map(({ id }) => id))
    const entry = await dm.post({
      author: PERSON,
      text: each.said,
      requestId: each.id,
    })
    await settle(workspace, clock, meter, clock.now() + 60_000)
    await within(
      5 * 60_000,
      `${each.id} got no reply.`,
      replyTo(dm, entry),
      meter,
    )
    // Quiet: the (answered) suggestion call, then the step.
    await settle(workspace, clock, meter, clock.now() + QUIET_MS + 5 * 60_000)

    const monitors = (await familiar.monitors.list()).filter(
      ({ id }) => !before.has(id),
    )
    const entities = [
      ...new Set(
        monitors.flatMap((monitor) =>
          names(monitor.when).map((name) => {
            const ref = monitor.signals[name]!
            return 'tool' in ref ? entityOf(home, ref) : JSON.stringify(ref)
          }),
        ),
      ),
    ]
    const announcements = (await dm.history({ order: 'ascending' }, 200)).items
      .filter(
        ({ kind, data }) =>
          kind === 'familiar.notice' &&
          (data as NoticeData).occurrence === undefined &&
          !(data as NoticeData).silent,
      )
      .map(({ data }) => (data as NoticeData).text)
    const { requests } = await workspace.usage.requests()
    const step = requests
      .filter(({ kind }) => kind === 'proactive')
      .map(({ input, cacheRead, output }) => ({ input, cacheRead, output }))

    let failure: string | undefined
    if (!each.entities) {
      if (monitors.length) {
        failure = `made a monitor on ${entities.join(', ')}`
      }
    } else if (monitors.length !== 1) {
      failure = `made ${monitors.length} monitors, not 1`
    } else if (!entities.every((entity) => each.entities!.includes(entity))) {
      failure = `reads ${entities.join(', ')}, not ${each.entities.join(' or ')}`
    } else if (announcements.length !== 1) {
      failure = `${announcements.length} announcements, not 1`
    }
    const tokens = meter.totals()
    progress(
      `${failure ? 'FAIL' : 'ok  '} ${each.id}: ${failure ?? (entities.join(', ') || 'no monitor')}; ${step.length} requests, ${tokens.input.toLocaleString()} in (${tokens.cacheRead.toLocaleString()} cached), ${tokens.output.toLocaleString()} out${announcements.length ? `; "${announcements.join(' / ')}"` : ''}`,
    )
    return {
      id: each.id,
      passed: !failure,
      ...(failure && { failure }),
      entities,
      announcements,
      requests: step,
      tokens,
      transcript,
    }
  } finally {
    await workspace.dismiss()
  }
}
