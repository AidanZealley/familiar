import type { Proactivity, Tag } from '@familiar-ai/core'
import { judgementPrompt } from '@familiar-ai/core/diagnostics'
import { createMeter, evalAccess } from '../memory-eval/model.ts'

type Firing = {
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
}

const firing = (
  id: string,
  [title, text]: [string, string],
  fired: Firing['fired'],
  context: Firing['context'],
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

const FIRINGS: Firing[] = [
  firing('tank-home', TANK, { tank: 'full' }, { presence: 'home' }),
  firing(
    'tank-running-dry',
    TANK,
    { tank: 'full' },
    { humidity: 48, dehumidifier: 'off' },
  ),
  firing('door-home', DOOR, { door: 'open' }, { presence: 'home' }, [
    'security',
  ]),
  firing(
    'door-away',
    DOOR,
    { door: 'open' },
    { presence: 'not_home' },
    ['security'],
    'follow-up',
  ),
  firing(
    'freezer-door-open',
    FREEZER,
    { temperature: -6 },
    { freezer_door: 'open' },
  ),
  firing(
    'freezer-closed',
    FREEZER,
    { temperature: -6 },
    { freezer_door: 'closed', power: 'on' },
  ),
  firing(
    'leak-valve-closed',
    LEAK,
    { leak: 'wet' },
    { main_valve: 'closed' },
    ['safety'],
    'follow-up',
  ),
  firing(
    'leak-valve-open',
    LEAK,
    { leak: 'wet' },
    { main_valve: 'open' },
    ['safety'],
    'follow-up',
  ),
  firing(
    'smoke-away',
    ['Smoke alarm', 'The kitchen smoke alarm is sounding.'],
    { smoke: 'detected' },
    { presence: 'not_home' },
    ['safety'],
    'follow-up',
  ),
  firing(
    'plant-rain',
    PLANT,
    { moisture: 12 },
    { rain_today_mm: 14 },
    ['info'],
    'quiet',
  ),
  firing(
    'plant-dry-spell',
    PLANT,
    { moisture: 12 },
    { rain_today_mm: 0 },
    ['info'],
    'quiet',
  ),
  firing(
    'window-heating',
    WINDOW,
    { window: 'open' },
    { heating: 'heating', outside_c: 2 },
    ['device'],
  ),
  firing(
    'window-mild',
    WINDOW,
    { window: 'open' },
    { heating: 'off', outside_c: 18 },
    ['device'],
  ),
  firing(
    'print-failed-away',
    ['Print', 'The print failed.'],
    { printer: 'error' },
    { presence: 'not_home', heater: 'off' },
    ['device'],
  ),
  firing(
    'print-done',
    ['Print', 'The print finished.'],
    { printer: 'complete' },
    { bed_c: 31 },
    ['device'],
  ),
  firing(
    'car-charged-peak',
    ['Car', 'The car is charged.'],
    { charge: 100 },
    { tariff: 'peak', charger: 'still drawing 7 kW' },
  ),
]

// Read each notice alongside its inputs to check factual accuracy and relevance.
const access = await evalAccess()
const meter = createMeter(100_000)
const models = access.models(meter)
const { model: ref } = access.memory
const model = models.getModel(ref.provider, ref.modelId)!
for (const { id, title, text, tags, proactivity, fired, context } of FIRINGS) {
  const prompt = judgementPrompt({
    name: 'Quill',
    persona: 'You’re a personal assistant. Be warm, brief and direct.',
    monitor: {
      notice: { title, text },
      tags,
      proactivity,
      context: Object.keys(context),
    },
    occurrence: { values: { ...fired, ...context }, firedAt: Date.now() },
  })
  const result = await models.completeSimple(model, prompt, {
    reasoning: 'low',
    maxTokens: 2000,
    signal: AbortSignal.timeout(30000),
  })
  const wording = result.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim()
  if (result.stopReason !== 'stop' || !wording) {
    throw new Error(`${id}: ${result.stopReason}, no usable notice`)
  }
  console.log(id, text, { fired, context }, wording)
}
console.log(meter.totals())
