import { parseArgs } from 'node:util'
import {
  createMeter,
  evalAccess,
  REPLY_MODEL,
  UsageLimitError,
} from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { runScenario, type ScenarioResult } from './run.ts'
import { scenarios } from './scenarios.ts'

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: REPLY_MODEL },
    only: { type: 'string' },
    'max-tokens': { type: 'string', default: '500000' },
  },
})

let access: Awaited<ReturnType<typeof evalAccess>>
try {
  access = await evalAccess({ model: values.model })
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const chosen = scenarios.filter(
  (scenario) => !values.only || scenario.id === values.only,
)
if (!chosen.length) {
  throw new Error(`No scenario ${values.only}.`)
}
const root = createMeter(Number(values['max-tokens']))
const results: ScenarioResult[] = []

try {
  for (const scenario of chosen) {
    console.log(`\n${scenario.id}: ${scenario.tests}`)
    results.push(await runScenario(scenario, access, root, console.log))
  }
} catch (error) {
  const left = chosen.filter((s) => !results.some((r) => r.id === s.id))
  console.error(error instanceof Error ? error.message : error)
  console.error(
    `${results.length} of ${chosen.length} scenarios finished; left: ${left.map((s) => s.id).join(', ')}. A scenario cut short is not a failure: run the command again${error instanceof UsageLimitError && error.resetAt ? ` after ${new Date(error.resetAt).toLocaleString()}` : ''}.`,
  )
  process.exitCode = 2
}

const passed = results.filter((result) => result.passed)
console.log(
  `\n${passed.length} of ${results.length} scenarios passed; ${root.totals().total.toLocaleString()} tokens.`,
)
console.log(
  `\nSaved ${saveResult('monitors', { model: access.names.reply, results })}`,
)
if (passed.length < results.length) {
  process.exitCode ||= 1
}
