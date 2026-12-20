import { parseArgs } from 'node:util'
import { createMeter, evalAccess, REPLY_MODEL } from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { EVENT_CASES, runEventCase, type EventResult } from './events.ts'

/**
 * Eval 7 through the eval's own sign-in, never the owner's:
 * `pnpm eval:events [--model <id>] [--only <case>]`. Exits 1 when any case
 * fails.
 */
const { values } = parseArgs({
  options: {
    model: { type: 'string', default: REPLY_MODEL },
    only: { type: 'string' },
    'max-tokens': { type: 'string', default: '1000000' },
  },
})

let access: Awaited<ReturnType<typeof evalAccess>>
try {
  access = await evalAccess({ model: values.model })
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
const root = createMeter(Number(values['max-tokens']))
const results: EventResult[] = []
for (const each of EVENT_CASES.filter(
  ({ id }) => !values.only || id === values.only,
)) {
  results.push(await runEventCase(each, access, root, console.log))
}

const passed = results.filter(({ passed }) => passed).length
console.log(
  `\n${passed} of ${results.length} passed; ${root.totals().total.toLocaleString()} tokens.`,
)
console.log(
  `\nSaved ${saveResult('events', { models: access.names, results })}`,
)
if (passed < results.length) {
  process.exitCode = 1
}
