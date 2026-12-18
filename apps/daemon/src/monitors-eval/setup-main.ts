import { parseArgs } from 'node:util'
import {
  createMeter,
  evalAccess,
  MEMORY_MODEL,
  REPLY_MODEL,
} from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { runSetup, SETUP_CASES, type SetupResult } from './setup.ts'

/**
 * Eval 6 through the eval's own sign-in, never the owner's:
 * `pnpm eval:setup [--memory-model <id>] [--only <case>]`. Exits 1 when
 * any case fails.
 */
const { values } = parseArgs({
  options: {
    'memory-model': { type: 'string', default: MEMORY_MODEL },
    only: { type: 'string' },
    'max-tokens': { type: 'string', default: '1000000' },
  },
})

let access: Awaited<ReturnType<typeof evalAccess>>
try {
  access = await evalAccess({
    model: REPLY_MODEL,
    memoryModel: values['memory-model'],
  })
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
const root = createMeter(Number(values['max-tokens']))
const results: SetupResult[] = []
for (const each of SETUP_CASES.filter(
  ({ id }) => !values.only || id === values.only,
)) {
  results.push(await runSetup(each, access, root, console.log))
}

const passed = results.filter(({ passed }) => passed).length
const steps = results.filter(({ requests }) => requests.length)
const sum = (pick: (result: SetupResult) => number) =>
  results.reduce((total, result) => total + pick(result), 0)
const input = sum(({ tokens }) => tokens.input)
const cached = sum(({ tokens }) => tokens.cacheRead)
const output = sum(({ tokens }) => tokens.output)
console.log(
  `\n${passed} of ${results.length} passed; ${steps.length} steps, ${sum(({ requests }) => requests.length)} requests; ${input.toLocaleString()} input (${cached.toLocaleString()} cached), ${output.toLocaleString()} output; mean ${Math.round((input + cached + output) / Math.max(1, steps.length)).toLocaleString()} a step.`,
)
console.log(`\nSaved ${saveResult('setup', { models: access.names, results })}`)
if (passed < results.length) {
  process.exitCode = 1
}
