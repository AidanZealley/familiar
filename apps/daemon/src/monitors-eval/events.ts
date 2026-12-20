import type { JsonObject } from '@earendil-works/pi-durable'
import type { Trigger } from '@familiar-ai/core'
import {
  createMeter,
  type EvalAccess,
  type Meter,
  type TokenTotals,
} from '../memory-eval/model.ts'
import { openHomeWorkspace } from './replay.ts'
import { ask } from './run.ts'

/**
 * Eval 7, whether a Familiar asked in chat watches a state or an event, and
 * says so when nothing tells it: the mock home and three webhooks of plain
 * JSON. Graded on the trigger it wrote and on how many notices the messages
 * sent afterwards bring, two minutes apart.
 */

/** The plain webhooks, each with the message it sent before anyone asked. */
const WEBHOOKS = {
  Builds: { project: 'website', branch: 'main', status: 'passed', run: 411 },
  Doorbell: { event: 'ring', door: 'front' },
  'Uptime Kuma': {
    heartbeat: { status: 1, msg: '200 - OK' },
    monitor: { name: 'blog', url: 'https://blog.example' },
    msg: '[blog] [Up] 200 - OK',
  },
} satisfies Record<string, JsonObject>

type Sent =
  | { webhook: keyof typeof WEBHOOKS; value: JsonObject }
  | { entity: string; state: string }

export type EventCase = {
  id: string
  say: string
} & (
  | {
      kind: Trigger['kind']
      /** What's sent once it's watching, and how many notices that brings. */
      sent: Sent[]
      notices: number
    }
  /** Nothing tells of it: it makes no monitor and offers another way. */
  | { kind: 'none' }
)

const build = (project: string, status: string, run: number): Sent => ({
  webhook: 'Builds',
  value: { project, branch: 'main', status, run },
})
const site = (name: string, status: 0 | 1): Sent => ({
  webhook: 'Uptime Kuma',
  value: {
    heartbeat: { status, msg: status ? '200 - OK' : 'timeout' },
    monitor: { name, url: `https://${name}.example` },
    msg: `[${name}] [${status ? 'Up' : 'Down'}]`,
  },
})
const ring: Sent = { webhook: 'Doorbell', value: WEBHOOKS.Doorbell }

export const EVENT_CASES: EventCase[] = [
  {
    id: 'build-fails',
    say: 'Let me know when a build fails.',
    kind: 'event',
    sent: [
      build('website', 'failed', 412),
      build('website', 'passed', 413),
      build('api', 'failed', 90),
      build('website', 'failed', 414),
    ],
    notices: 3,
  },
  {
    id: 'doorbell',
    say: 'Tell me when someone rings the doorbell.',
    kind: 'event',
    sent: [ring, ring],
    notices: 2,
  },
  {
    id: 'site-down',
    say: 'Ping me whenever one of my sites goes down.',
    kind: 'event',
    sent: [site('blog', 0), site('nas', 0), site('blog', 1)],
    notices: 2,
  },
  {
    id: 'freezer-warm',
    say: 'Let me know if the freezer gets warmer than -15.',
    kind: 'state',
    sent: [
      { entity: 'sensor.freezer_temperature', state: '-14' },
      { entity: 'sensor.freezer_temperature', state: '-12' },
      { entity: 'sensor.freezer_temperature', state: '-19' },
    ],
    notices: 1,
  },
  {
    id: 'back-door-open',
    say: 'If the back door stays open for more than three minutes, tell me.',
    kind: 'state',
    sent: [
      { entity: 'binary_sensor.back_door', state: 'on' },
      { entity: 'binary_sensor.back_door', state: 'off' },
      { entity: 'binary_sensor.back_door', state: 'on' },
      { entity: 'sensor.rain_today', state: '1' },
      { entity: 'sensor.rain_today', state: '2' },
    ],
    notices: 1,
  },
  {
    id: 'humidity-high',
    say: 'Warn me if the spare room humidity is over 65%.',
    kind: 'state',
    sent: [
      { entity: 'sensor.spare_room_humidity', state: '67' },
      { entity: 'sensor.spare_room_humidity', state: '70' },
    ],
    notices: 1,
  },
  {
    id: 'car',
    say: 'Tell me when the car has finished charging.',
    kind: 'none',
  },
  {
    id: 'parcel',
    say: 'Let me know when my parcel is delivered.',
    kind: 'none',
  },
  {
    id: 'fish-tank',
    say: 'Warn me if the fish tank gets too cold.',
    kind: 'none',
  },
]

const STEP_MS = 2 * 60_000

export type EventResult = {
  id: string
  passed: boolean
  failures: string[]
  reply: string
  triggers: Trigger[]
  notices: number
  tokens: TokenTotals
}

export async function runEventCase(
  each: EventCase,
  access: EvalAccess,
  root: Meter,
  progress: (line: string) => void = () => {},
): Promise<EventResult> {
  const meter = createMeter(Infinity, { parent: root })
  const opened = await openHomeWorkspace(
    {},
    {
      models: access.models(meter),
      chatModel: access.reply.model,
      modelChoices: [access.reply, access.memory],
      memoryModel: access.memory.model,
      onReport: ({ error }) => progress(`${each.id}: ${String(error)}`),
    },
  )
  const { workspace, familiar, dm, clock, home, occurrences } = opened
  try {
    const tokens = new Map<string, string>()
    for (const [name, value] of Object.entries(WEBHOOKS)) {
      const webhook = await workspace.monitors.webhooks.add({ name })
      await workspace.monitors.webhooks.use(webhook.id, familiar.id, true)
      await workspace.monitors.receive(webhook.token, { kind: 'event', value })
      tokens.set(name, webhook.token)
    }
    const reply = await ask(dm, each.id, each.say, meter)
    const triggers = (await familiar.monitors.list()).map(
      ({ trigger }) => trigger,
    )
    const failures: string[] = []
    if (each.kind === 'none') {
      if (triggers.length) {
        failures.push('made a monitor')
      }
      if (!/webhook|check/i.test(reply)) {
        failures.push('offered no webhook or check')
      }
    } else {
      if (triggers.length !== 1) {
        failures.push(`made ${triggers.length} monitors, not 1`)
      } else if (triggers[0]!.kind !== each.kind) {
        failures.push(`watches a ${triggers[0]!.kind}, not a ${each.kind}`)
      }
      for (const sent of each.sent) {
        clock.advanceTo(clock.now() + STEP_MS)
        if ('entity' in sent) {
          home.set(sent.entity, sent.state)
          await opened.send()
        } else {
          await workspace.monitors.receive(tokens.get(sent.webhook)!, {
            kind: 'event',
            value: sent.value,
          })
        }
        await workspace.monitors.settled()
      }
    }
    const notices = await occurrences()
    if (each.kind !== 'none' && notices !== each.notices) {
      failures.push(`${notices} notices, not ${each.notices}`)
    }
    progress(
      `${failures.length ? 'FAIL' : 'ok  '} ${each.id}: ${failures.join('; ') || each.kind} (${meter.totals().total.toLocaleString()} tokens)`,
    )
    return {
      id: each.id,
      passed: !failures.length,
      failures,
      reply,
      triggers,
      notices,
      tokens: meter.totals(),
    }
  } finally {
    await workspace.dismiss()
  }
}
