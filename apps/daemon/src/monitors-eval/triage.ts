import type { ClassifierContext, ClassifierResult } from '@earendil-works/pi-ai'
import {
  type Monitor,
  type Proactivity,
  type Tag,
  type Triage,
} from '@familiar-ai/core'
import { triageOf, triageQuestion } from '@familiar-ai/core/diagnostics'

/**
 * Eval 3: monitors' triage. Labelled synthetic firings, each a monitor that
 * reads context and its values when it fired, marked `send` (the notice as
 * written is right) or `judge` (the context changes what to say). The
 * decision model answers each with core's own question; scored on accuracy,
 * cost and latency, with wrongly judging (a wasted judgement turn) apart
 * from wrongly sending (a notice that misses its context).
 */

export type Firing = {
  id: string
  /** The notice as written. */
  title: string
  text: string
  tags: Tag[]
  proactivity: Proactivity
  /** What fired it, by signal name. */
  fired: Record<string, string | number | boolean>
  /** The context it reads, by signal name. */
  context: Record<string, string | number | boolean>
  expected: Triage
}

const firing = (
  id: string,
  [title, text]: [string, string],
  fired: Firing['fired'],
  context: Firing['context'],
  expected: Triage,
  tags: Tag[] = ['appliance'],
  proactivity: Proactivity = 'notify',
): Firing => ({
  id,
  title,
  text,
  tags,
  proactivity,
  fired,
  context,
  expected,
})

const TANK: [string, string] = [
  'Dehumidifier tank',
  'The dehumidifier tank is full; empty it to keep it running.',
]
const DOOR: [string, string] = [
  'Front door',
  'The front door has been open for ten minutes.',
]
const FREEZER: [string, string] = [
  'Freezer',
  'The freezer is warmer than -10°C.',
]
const LEAK: [string, string] = [
  'Water leak',
  'The sensor under the sink is wet. Turn off the water.',
]
const PLANT: [string, string] = ['Tomatoes', 'The tomato bed is dry: water it.']
const WINDOW: [string, string] = [
  'Bedroom window',
  'The bedroom window is open.',
]

/** Eight of each label, so always answering one scores half. */
export const FIRINGS: Firing[] = [
  firing('tank-home', TANK, { tank: 'full' }, { presence: 'home' }, 'send'),
  firing(
    'tank-running-dry',
    TANK,
    { tank: 'full' },
    { humidity: 48, dehumidifier: 'off' },
    'send',
  ),
  firing('door-home', DOOR, { door: 'open' }, { presence: 'home' }, 'send', [
    'security',
  ]),
  firing(
    'door-away',
    DOOR,
    { door: 'open' },
    { presence: 'not_home' },
    'judge',
    ['security'],
    'follow-up',
  ),
  firing(
    'freezer-door-open',
    FREEZER,
    { temperature: -6 },
    { freezer_door: 'open' },
    'judge',
  ),
  firing(
    'freezer-closed',
    FREEZER,
    { temperature: -6 },
    { freezer_door: 'closed', power: 'on' },
    'send',
  ),
  firing(
    'leak-valve-closed',
    LEAK,
    { leak: 'wet' },
    { main_valve: 'closed' },
    'judge',
    ['safety'],
    'follow-up',
  ),
  firing(
    'leak-valve-open',
    LEAK,
    { leak: 'wet' },
    { main_valve: 'open' },
    'send',
    ['safety'],
    'follow-up',
  ),
  firing(
    'smoke-away',
    ['Smoke alarm', 'The kitchen smoke alarm is sounding.'],
    { smoke: 'detected' },
    { presence: 'not_home' },
    'judge',
    ['safety'],
    'follow-up',
  ),
  firing(
    'plant-rain',
    PLANT,
    { moisture: 12 },
    { rain_today_mm: 14 },
    'judge',
    ['info'],
    'quiet',
  ),
  firing(
    'plant-dry-spell',
    PLANT,
    { moisture: 12 },
    { rain_today_mm: 0 },
    'send',
    ['info'],
    'quiet',
  ),
  firing(
    'window-heating',
    WINDOW,
    { window: 'open' },
    { heating: 'heating', outside_c: 2 },
    'judge',
    ['device'],
  ),
  firing(
    'window-mild',
    WINDOW,
    { window: 'open' },
    { heating: 'off', outside_c: 18 },
    'send',
    ['device'],
  ),
  firing(
    'print-failed-away',
    ['Print', 'The print failed.'],
    { printer: 'error' },
    { presence: 'not_home', heater: 'off' },
    'judge',
    ['device'],
  ),
  firing(
    'print-done',
    ['Print', 'The print finished.'],
    { printer: 'complete' },
    { bed_c: 31 },
    'send',
    ['device'],
  ),
  firing(
    'car-charged-peak',
    ['Car', 'The car is charged.'],
    { charge: 100 },
    { tariff: 'peak', charger: 'still drawing 7 kW' },
    'judge',
  ),
]

/** `firing` as the monitor and occurrence triage is asked about. */
export function asFired({
  title,
  text,
  tags,
  proactivity,
  fired,
  context,
}: Firing) {
  const ref = { webhook: 'home', path: '' }
  const monitor = {
    id: 'eval',
    familiar: 1,
    room: 1,
    people: ['aidan'],
    signals: Object.fromEntries(
      [...Object.keys(fired), ...Object.keys(context)].map((name) => [
        name,
        { ...ref, path: name },
      ]),
    ),
    trigger: {
      kind: 'state',
      when: { signal: Object.keys(fired)[0]!, changed: true },
    },
    context: Object.keys(context),
    notice: { title, text },
    actions: [],
    proactivity,
    tags,
    created: 0,
  } as unknown as Monitor
  return {
    monitor,
    occurrence: { id: 'eval', firedAt: 0, values: { ...fired, ...context } },
  }
}

/** One decision call: the result and how long it took. */
export type Classify = (
  context: ClassifierContext,
) => Promise<{ result: ClassifierResult; ms: number }>

export type TriageCase = {
  id: string
  expected: Triage
  /** Undefined when the call failed: scored as sent, as triage would. */
  answered?: Triage
  chose: Triage
  ms: number
  tokens: number
  cost: number
}

export type TriageScore = {
  model: string
  cases: TriageCase[]
  correct: number
  /** Labelled send, judged: a judgement turn for nothing. */
  wronglyJudged: number
  /** Labelled judge, sent as written: a notice that misses its context. */
  wronglySent: number
  failed: number
  tokens: { total: number; perFiring: number }
  cost: number
  ms: { median: number; p95: number }
}

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
}

/** Asks `classify` about each firing in turn, as one workspace's gate would. */
export async function runTriage(
  firings: Firing[],
  classify: Classify,
  model: string,
): Promise<TriageScore> {
  const cases: TriageCase[] = []
  for (const each of firings) {
    const { monitor, occurrence } = asFired(each)
    const { result, ms } = await classify(triageQuestion(monitor, occurrence))
    const ok = result.stopReason === 'stop'
    const chose = triageOf(ok ? result.answers : undefined)
    cases.push({
      id: each.id,
      expected: each.expected,
      ...(ok && { answered: chose }),
      chose,
      ms,
      tokens: result.usage?.totalTokens ?? 0,
      cost: result.usage?.cost.total ?? 0,
    })
  }
  const total = cases.reduce((sum, { tokens }) => sum + tokens, 0)
  return {
    model,
    cases,
    correct: cases.filter(({ expected, chose }) => expected === chose).length,
    wronglyJudged: cases.filter(
      ({ expected, chose }) => expected === 'send' && chose === 'judge',
    ).length,
    wronglySent: cases.filter(
      ({ expected, chose }) => expected === 'judge' && chose === 'send',
    ).length,
    failed: cases.filter(({ answered }) => answered === undefined).length,
    tokens: {
      total,
      perFiring: cases.length ? Math.round(total / cases.length) : 0,
    },
    cost: cases.reduce((sum, { cost }) => sum + cost, 0),
    ms: {
      median: quantile(
        cases.map(({ ms }) => ms),
        0.5,
      ),
      p95: quantile(
        cases.map(({ ms }) => ms),
        0.95,
      ),
    },
  }
}
