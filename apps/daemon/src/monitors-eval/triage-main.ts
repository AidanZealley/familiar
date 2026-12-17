import { parseArgs } from 'node:util'
import { TRIAGE_TIMEOUT_MS } from '@familiar-ai/core/diagnostics'
import { evalDirectory } from '../memory-eval/longmem-data.ts'
import { saveResult } from '../memory-eval/results.ts'
import { FIRINGS, runTriage } from './triage.ts'

/**
 * Eval 3 on a real decision model, through the eval's own logins, never
 * the owner's: `pnpm eval:triage [--model <classifier id>]`. Jev (through
 * an OpenRouter key saved with the eval's data directory) unless told
 * otherwise.
 */
const { values } = parseArgs({ options: { model: { type: 'string' } } })

// Before the daemon's config is read, so its logins are the eval's.
process.env.FAMILIAR_DATA_DIR = evalDirectory()
const { openModels } = await import('../models.ts')
const models = openModels()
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
      signal: AbortSignal.timeout(TRIAGE_TIMEOUT_MS),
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
