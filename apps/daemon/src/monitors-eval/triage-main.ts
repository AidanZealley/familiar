import { parseArgs } from 'node:util'
import { createMeter, evalAccess } from '../memory-eval/model.ts'
import { saveResult } from '../memory-eval/results.ts'
import { FIRINGS, runTriage } from './triage.ts'

/**
 * Eval 3 on a real decision model, through the eval's own sign-in:
 * `pnpm eval:triage [--model <classifier id>]`. Jev unless told otherwise.
 */
const { values } = parseArgs({ options: { model: { type: 'string' } } })

let access: Awaited<ReturnType<typeof evalAccess>>
try {
  access = await evalAccess()
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const models = access.models(createMeter(Number.MAX_SAFE_INTEGER))
const offered = await models.getAvailableOfType('classifier')
const model =
  offered.find(({ id }) => id === values.model) ??
  (values.model ? undefined : offered.find(({ id }) => id.includes('jev')))
if (!model) {
  console.error(
    `No decision model ${values.model ?? 'jev'}; offered: ${offered.map(({ id }) => id).join(', ') || 'none'}.`,
  )
  process.exit(1)
}

const score = await runTriage(
  FIRINGS,
  async (context) => {
    const started = performance.now()
    const result = await models.classify(model, context, {
      signal: AbortSignal.timeout(30_000),
    })
    return { result, ms: Math.round(performance.now() - started) }
  },
  `${model.provider}/${model.id}`,
)

for (const { id, expected, chose, answered, ms } of score.cases) {
  const mark =
    answered === undefined ? 'failed' : expected === chose ? 'ok' : 'WRONG'
  console.log(
    `${mark.padEnd(6)} ${id}: expected ${expected}, chose ${chose} (${ms} ms)`,
  )
}
console.log(
  `\n${score.correct} of ${score.cases.length} right; wrongly judged ${score.wronglyJudged}, wrongly sent ${score.wronglySent}, failed ${score.failed}; ${score.tokens.perFiring} tokens a firing; median ${score.ms.median} ms, p95 ${score.ms.p95} ms.`,
)
console.log(`\nSaved ${saveResult('triage', score)}`)
