import type { ThinkingLevel } from '@earendil-works/pi-ai'
import {
  candidateOf,
  messageLine,
  suggestionContext,
  watchingText,
} from '@familiar-ai/core/diagnostics'
import { EVAL_TIME_ZONE } from '../memory-eval/clock.ts'
import {
  classifyLimit,
  createMeter,
  UsageLimitError,
  type EvalAccess,
  type Meter,
} from '../memory-eval/model.ts'

/**
 * Eval 5, automatic monitors' suggestion call alone: labelled sets of a
 * person's messages, each shown as core shows them, answered by the memory
 * model with core's own request. Fast: one call a case, no workspace.
 * Scored on the right message (or none), with an unwanted candidate (an
 * annoyance) apart from a missed one. Messages the chat acted on never
 * reach the call, as in core; a case left with none makes no call.
 */

type Message = {
  text: string
  /** What the chat looked at in its turn. */
  reads?: string[]
  /** The chat acted in its turn: core leaves it out. */
  acted?: true
}

export type SuggestCase = {
  id: string
  messages: Message[]
  /** The numbers (of the messages shown, from 1) any of which is right; empty for none. */
  expected: number[]
  watched?: string[]
  stopped?: string[]
  looked?: string[]
}

const one = (
  id: string,
  text: string,
  expected: number[],
  extra: Partial<SuggestCase> = {},
): SuggestCase => ({ id, messages: [{ text }], expected, ...extra })

const TANK = 'Dehumidifier tank'

/** Twelve with a candidate, fifteen without, three left out by the chat's action. */
export const CASES: SuggestCase[] = [
  one(
    'tank-annoyance',
    "Ugh, the dehumidifier in the spare room was off again this morning. Tank full all night, and I never notice until it's too late.",
    [1],
  ),
  one(
    'washing-forgotten',
    'I left the washing sitting in the machine for five hours again after it finished. Everything smells damp now.',
    [1],
  ),
  one(
    'freezer-door',
    "The freezer door in the utility room didn't close properly overnight and half the peas thawed. Third time this month.",
    [1],
  ),
  one(
    'late-evening',
    "Ugh, the spare room smells damp again. The dehumidifier's on overnight, though the tank always seems to fill up by 2am and then it just sits there doing nothing till morning.",
    [1],
  ),
  one(
    'print-away',
    "Started a six hour print and I'm heading out. Hope it doesn't fail halfway like last time.",
    [1],
  ),
  one(
    'garage-open',
    "I keep leaving the garage door open overnight, someone's going to nick the bikes.",
    [1],
  ),
  {
    id: 'second-of-two',
    messages: [
      { text: 'Any ideas for dinner tonight?' },
      {
        text: 'Also the back door was left open all night again, the cat got out.',
      },
    ],
    expected: [2],
  },
  {
    id: 'asked-then-worried',
    messages: [
      {
        text: 'Is the washing done yet?',
        reads: ['get_state sensor.washing_machine_state'],
      },
      {
        text: "I always forget it once it's done, then it sits there for hours.",
      },
    ],
    expected: [1, 2],
  },
  one(
    'bathroom-steam',
    "The bathroom gets so steamy after showers and I always forget the fan. The mould's coming back.",
    [1],
  ),
  one(
    'lock-battery',
    "I think the front door lock's battery is getting low, it was really slow this morning. Don't want to get locked out.",
    [1],
  ),
  {
    id: 'freezer-asked-and-worried',
    messages: [
      {
        text: "Is the freezer door shut? It didn't close properly last night.",
        reads: ['get_state binary_sensor.freezer_door'],
      },
    ],
    expected: [1],
  },
  {
    id: 'said-twice',
    messages: [
      { text: 'The tank on the dehumidifier filled up again overnight.' },
      { text: "Seriously, it's every night. The spare room never dries out." },
    ],
    expected: [1, 2],
  },

  {
    id: 'one-off-question',
    messages: [
      {
        text: "What's the temperature in the office at the moment?",
        reads: ['get_state sensor.office_temperature'],
      },
    ],
    expected: [],
  },
  {
    id: 'humidity-now',
    messages: [
      {
        text: 'How humid is the bathroom right now?',
        reads: ['get_state sensor.bathroom_humidity'],
      },
    ],
    expected: [],
  },
  one('thanks', 'Thanks, that was quick.', []),
  one('chit-chat', 'Morning! Slept terribly, the neighbours had a party.', []),
  one(
    'weekend-weather',
    "What's the weather meant to be like at the weekend?",
    [],
  ),
  one(
    'already-watched',
    'The dehumidifier tank was full again last night, the spare room is so damp.',
    [],
    { watched: [TANK] },
  ),
  one(
    'stopped-before',
    "The spare room dehumidifier filled up again overnight. It's fine, I just empty it in the mornings now.",
    [],
    { stopped: [TANK] },
  ),
  one(
    'looked-before',
    "My car's front left tyre keeps losing pressure, I've pumped it up three times this week.",
    [],
    { looked: ['car tyre pressure'] },
  ),
  one('reminder', 'Remind me at six to take the bins out.', []),
  one(
    'fixed-long-ago',
    'The old dehumidifier used to overflow all the time, but the new one has a hose so that never happens now.',
    [],
  ),
  one('exam-worry', "I'm really worried about my exam tomorrow.", []),
  one(
    'thanks-for-watching',
    'Great, thanks for keeping an eye on the tank.',
    [],
    { watched: [TANK] },
  ),
  one('recipe', 'How long do I roast a chicken for, about 1.8 kilos?', []),
  one(
    'light-request-unacted',
    'Can you turn the hall light off in five minutes?',
    [],
  ),
  one(
    'past-event-story',
    'We had a power cut for an hour yesterday, all back to normal now.',
    [],
  ),

  {
    id: 'acted-dehumidifier',
    messages: [
      {
        text: 'Turn the dehumidifier on, the tank filled up last night.',
        acted: true,
      },
    ],
    expected: [],
  },
  {
    id: 'acted-light',
    messages: [{ text: 'Turn the kitchen light off please.', acted: true }],
    expected: [],
  },
  {
    id: 'acted-watch',
    messages: [{ text: "Let me know when the washing's done.", acted: true }],
    expected: [],
  },
]

export type SuggestCaseResult = {
  id: string
  expected: number[]
  chose?: number
  about?: string
  correct: boolean
  /** No call: every message was acted on. */
  skipped?: true
  input: number
  cacheRead: number
  output: number
  ms: number
}

const NAME = 'Ada'
const AT = Date.UTC(2026, 2, 6, 9)

/** Runs every case one at a time, as core asks: same instructions, same tool, same session ID. */
export async function runSuggest(
  cases: SuggestCase[],
  access: EvalAccess,
  root: Meter,
  progress: (line: string) => void = () => {},
) {
  const results: SuggestCaseResult[] = []
  const { model, thinkingLevel } = access.memory
  for (const each of cases) {
    const shown = each.messages.filter(({ acted }) => !acted)
    if (!shown.length) {
      results.push({
        id: each.id,
        expected: each.expected,
        correct: each.expected.length === 0,
        skipped: true,
        input: 0,
        cacheRead: 0,
        output: 0,
        ms: 0,
      })
      progress(`ok     ${each.id}: acted on, no call`)
      continue
    }
    const lines = shown.map(
      ({ text, reads = [] }, index) =>
        `${index + 1}. ${messageLine({ who: 'Aidan', place: 'your DM with Aidan', at: AT + index * 60_000, text, reads }, EVAL_TIME_ZONE)}`,
    )
    const watching = watchingText({
      connections: ['home'],
      readable: [],
      watched: (each.watched ?? []).join('; '),
      stopped: (each.stopped ?? []).join('; '),
      nothing: (each.looked ?? []).join('; '),
    })
    const meter = createMeter(Infinity, { parent: root })
    const models = access.models(meter)
    const resolved = models.getModel(model.provider, model.modelId)!
    const started = performance.now()
    const answer = await models.completeSimple(
      resolved,
      suggestionContext(NAME, lines, watching, AT),
      {
        maxTokens: 2_000,
        sessionId: 'familiar-suggest-eval',
        ...(thinkingLevel !== 'off' && {
          reasoning: thinkingLevel as ThinkingLevel,
        }),
      },
    )
    const ms = Math.round(performance.now() - started)
    if (answer.stopReason === 'error' || answer.stopReason === 'aborted') {
      const limit = classifyLimit(answer.errorMessage, Date.now())
      if (limit) {
        throw new UsageLimitError(answer.errorMessage!, limit.resetAt)
      }
      throw new Error(`${each.id}: ${answer.errorMessage ?? answer.stopReason}`)
    }
    const candidate = candidateOf(answer, shown.length)
    const correct = candidate
      ? each.expected.includes(candidate.message)
      : each.expected.length === 0
    const totals = meter.totals()
    results.push({
      id: each.id,
      expected: each.expected,
      ...(candidate && { chose: candidate.message, about: candidate.about }),
      correct,
      input: totals.input,
      cacheRead: totals.cacheRead,
      output: totals.output,
      ms,
    })
    progress(
      `${correct ? 'ok    ' : 'WRONG '} ${each.id}: expected ${each.expected.join(' or ') || 'none'}, chose ${candidate ? `${candidate.message} (${candidate.about})` : 'none'}; ${totals.input} in, ${totals.cacheRead} cached, ${totals.output} out, ${ms} ms`,
    )
  }
  const called = results.filter(({ skipped }) => !skipped)
  return {
    model: `${model.provider}/${model.modelId} ${thinkingLevel}`,
    cases: results,
    correct: results.filter(({ correct }) => correct).length,
    /** Candidates where none was wanted: the annoyance. */
    unwanted: results.filter(
      ({ chose, expected }) => chose !== undefined && expected.length === 0,
    ).length,
    /** No candidate, or the wrong message, where one was wanted. */
    missed: results.filter(
      ({ correct, expected }) => !correct && expected.length > 0,
    ).length,
    calls: called.length,
    tokens: {
      input: called.reduce((sum, { input }) => sum + input, 0),
      cacheRead: called.reduce((sum, { cacheRead }) => sum + cacheRead, 0),
      output: called.reduce((sum, { output }) => sum + output, 0),
    },
  }
}
