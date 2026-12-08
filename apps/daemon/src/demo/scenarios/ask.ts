import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import type { Scenario } from './scenario.ts'

// Each kind of question for the person: Familiar asking before Home
// Assistant unlocks a door, then the bench server asking yes or no before
// a print, as Topsail does, and asking for a spool's details in a form.

const call = (name: string, args: Record<string, string> = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

export const ask: Scenario = {
  start: () =>
    call('mcp__home-assistant__unlock', { entity_id: 'lock.front_door' }),
  replies: {
    'mcp__home-assistant__unlock': () =>
      call('mcp__bench__start_print', { file: 'benchy.gcode' }),
    mcp__bench__start_print: () => call('mcp__bench__log_spool'),
    mcp__bench__log_spool: (output) =>
      fauxAssistantMessage(
        `That's every kind of question. The bench said: ${output}`,
      ),
  },
}
