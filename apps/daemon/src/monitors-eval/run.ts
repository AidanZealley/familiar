import type { Monitor } from '@familiar-ai/core'
import { replyTo } from '@familiar-ai/core/diagnostics'
import {
  createMeter,
  type EvalAccess,
  type Meter,
  type TokenTotals,
} from '../memory-eval/model.ts'
import { replyText, within } from '../memory-eval/settle.ts'
import { openHomeWorkspace, PERSON, score, type Score } from './replay.ts'
import type { Scenario } from './scenarios.ts'

const REPLY_TIMEOUT = 5 * 60_000

export type ScenarioResult = Score & {
  id: string
  replies: string[]
  /** What it wrote. */
  monitors: Monitor[]
  tokens: TokenTotals
}

/**
 * Plays `scenario` on `access`'s reply model: the person's messages in their
 * DM with a Familiar that has the mock home, then the timeline against
 * whatever monitors it wrote.
 */
export async function runScenario(
  scenario: Scenario,
  access: EvalAccess,
  root: Meter,
  progress: (message: string) => void = () => {},
): Promise<ScenarioResult> {
  const meter = createMeter(Infinity, { parent: root })
  const sameModel = access.memory.model.modelId === access.reply.model.modelId
  const opened = await openHomeWorkspace(scenario, {
    models: access.models(meter),
    chatModel: access.reply.model,
    modelChoices: sameModel ? [access.reply] : [access.reply, access.memory],
    memoryModel: access.memory.model,
    onReport: ({ error }) => progress(`${scenario.id}: ${String(error)}`),
  })
  try {
    const replies: string[] = []
    for (const [index, text] of scenario.say.entries()) {
      const entry = await opened.dm.post({
        author: PERSON,
        text,
        requestId: `${scenario.id}:${index}`,
      })
      const answer = await within(
        REPLY_TIMEOUT,
        `${scenario.id} got no reply in time.`,
        replyTo(opened.dm, entry),
        meter,
      )
      meter.check()
      replies.push(
        answer.outcome === 'answered' ? replyText(answer.messages) : '',
      )
    }
    const monitors = await opened.familiar.monitors.list()
    const fired = await opened.replay()
    const result = score(
      scenario,
      opened.home,
      monitors,
      fired,
      replies.join('\n'),
    )
    progress(
      `${scenario.id}: ${result.passed ? 'pass' : `FAIL ${result.failures.join('; ')}`} (${meter.totals().total.toLocaleString()} tokens)`,
    )
    return {
      id: scenario.id,
      ...result,
      replies,
      monitors,
      tokens: meter.totals(),
    }
  } finally {
    await opened.workspace.dismiss()
  }
}
