import { parseArgs } from 'node:util'
import {
  createMeter,
  evalAccess,
  MEMORY_MODEL,
  REPLY_MODEL,
} from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { CASES, runSuggest } from './suggest.ts'

/**
 * Eval 5 through the eval's own sign-in, never the owner's:
 * `pnpm eval:suggest [--memory-model <id>] [--only <case>]`. Exits 1 when
 * any case is wrong.
 */
const { values } = parseArgs({
  options: {
    'memory-model': { type: 'string', default: MEMORY_MODEL },
    only: { type: 'string' },
    'max-tokens': { type: 'string', default: '400000' },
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
const chosen = CASES.filter(({ id }) => !values.only || id === values.only)
const score = await runSuggest(
  chosen,
  access,
  createMeter(Number(values['max-tokens'])),
  console.log,
)
const { input, cacheRead, output } = score.tokens
console.log(
  `\n${score.correct} of ${score.cases.length} right (${score.unwanted} unwanted, ${score.missed} missed); ${score.calls} calls, ${input.toLocaleString()} input (${cacheRead.toLocaleString()} cached), ${output.toLocaleString()} output; mean ${Math.round((input + output) / Math.max(1, score.calls)).toLocaleString()} a call.`,
)
console.log(`\nSaved ${saveResult('suggest', score)}`)
if (score.correct < score.cases.length) {
  process.exitCode = 1
}
