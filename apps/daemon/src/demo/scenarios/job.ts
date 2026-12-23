import { setTimeout } from 'node:timers/promises'
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import type { ScriptedRequest } from '@familiar-ai/core/models/scripted'
import { textOf, type Scenario } from './scenario.ts'

/**
 * A background job long enough to chat beside: it runs a tool, attaches a
 * model, asks before it unlocks a door, and reports. The chat starts it here;
 * `jobReply` is the job itself.
 */
export const job: Scenario = {
  start: () =>
    fauxAssistantMessage(
      fauxToolCall('start_job', {
        title: 'Model the bracket',
        brief: 'Model a 40 mm shelf bracket, save it and say where it is.',
      }),
      { stopReason: 'toolUse' },
    ),
  replies: {
    // Refused while one is already running.
    start_job: (output) =>
      fauxAssistantMessage(
        fauxText(
          output.startsWith('Started')
            ? "On it. I'll work on the bracket in the background."
            : output,
        ),
      ),
  },
}

/** How long the job spends on each step, so it can be watched. */
const STEP_MS = 8_000

const steps = [
  () => fauxToolCall('demo_forecast', { city: 'London' }),
  () => fauxToolCall('demo_model', {}),
  () =>
    fauxToolCall('mcp__home-assistant__unlock', {
      entity_id: 'lock.front_door',
    }),
]

/** Whether a request is a background job's own, not a chat's. */
export const isJob = ({ context }: ScriptedRequest) =>
  context.messages.some(
    (message) =>
      message.role === 'user' &&
      textOf(message.content).startsWith('[Background job '),
  )

/** What the job does next. */
export async function jobReply({ context: { messages } }: ScriptedRequest) {
  await setTimeout(STEP_MS)
  const step =
    steps[messages.filter(({ role }) => role === 'toolResult').length]
  return step
    ? fauxAssistantMessage(step(), {
        stopReason: 'toolUse',
      })
    : fauxAssistantMessage(
        'Modelled the bracket: 40 mm arms, 4 mm thick, two screw holes. Saved as bracket.stl.',
      )
}

/** The chat telling the person what came of it. */
export const jobReported = ({
  outcome,
  text,
}: Extract<ScriptedRequest, { type: 'job-report' }>) => {
  // The lines after it name the files that came with it, for the model.
  const [report] = text.split('\n')
  return fauxAssistantMessage(
    outcome === 'finished'
      ? `The bracket's done. ${report}`
      : `The bracket didn't get finished. ${report}`,
  )
}
