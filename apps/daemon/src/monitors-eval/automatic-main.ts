import { parseArgs } from 'node:util'
import {
  createMeter,
  evalAccess,
  MEMORY_MODEL,
  REPLY_MODEL,
  UsageLimitError,
} from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { runAutomatic, scenarios, type AutomaticResult } from './automatic.ts'

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: REPLY_MODEL },
    'memory-model': { type: 'string', default: MEMORY_MODEL },
    only: { type: 'string' },
    'max-tokens': { type: 'string', default: '3000000' },
  },
})

let access: Awaited<ReturnType<typeof evalAccess>>
try {
  access = await evalAccess({
    model: values.model,
    memoryModel: values['memory-model'],
  })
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
const results: AutomaticResult[] = []

try {
  for (const scenario of chosen) {
    console.log(`\n${scenario.id}: ${scenario.tests}`)
    results.push(await runAutomatic(scenario, access, root, console.log))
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
const setups = results.flatMap((result) => result.setupRequests)
const suggestions = results.flatMap((result) => result.suggestions)
const sizes = (calls: typeof setups) => {
  const totals = calls.map((c) => c.input + c.cacheRead + c.output)
  return calls.length
    ? `mean ${Math.round(totals.reduce((a, b) => a + b, 0) / calls.length).toLocaleString()}, largest ${Math.max(...totals).toLocaleString()} tokens`
    : 'none'
}
console.log(
  `\n${passed.length} of ${results.length} scenarios passed; ${root.totals().total.toLocaleString()} tokens; ${suggestions.length} suggestion calls (${sizes(suggestions)}); ${setups.length} set-up steps (${sizes(setups)}).`,
)
console.log(
  `\nSaved ${saveResult('automatic', { models: access.names, results })}`,
)
if (passed.length < results.length) {
  process.exitCode ||= 1
}
