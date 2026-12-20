import type { Monitor, RoomApi } from '@familiar-ai/core'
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

/** Says `text` in `dm` as the person, and returns the Familiar's reply, '' if none. */
export async function ask(
  dm: RoomApi,
  requestId: string,
  text: string,
  meter: Meter,
) {
  const entry = await dm.post({ author: PERSON, text, requestId })
  const answer = await within(
    REPLY_TIMEOUT,
    `${requestId} got no reply in time.`,
    replyTo(dm, entry),
    meter,
  )
  meter.check()
  return answer.outcome === 'answered' ? replyText(answer.messages) : ''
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
      replies.push(await ask(opened.dm, `${scenario.id}:${index}`, text, meter))
    }
    const monitors = await opened.familiar.monitors.list()
    const fired = await opened.replay()
    const result = score(scenario, monitors, fired, replies.join('\n'))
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
