import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { SHOW_ON_DISPLAY } from '../../displays/plugin.ts'
import { lastMessage, offeredTools, type Scenario } from './scenario.ts'

/**
 * Changes a display, as "show your browser on the Kitchen TV display" asks:
 * the browser, computer or home if it's named, else the Familiar itself.
 */
export const display: Scenario = {
  start: (context) => {
    if (!offeredTools(context).includes(SHOW_ON_DISPLAY)) {
      return fauxAssistantMessage(
        'I can’t use displays: switch Displays on in my settings.',
      )
    }
    const text = lastMessage(context)
    const show = /\b(browser|computer|home)\b/i.exec(text)?.[1]?.toLowerCase()
    const name = /\bon (?:the )?(.+?) display\b/i.exec(text)?.[1]
    return fauxAssistantMessage(
      fauxToolCall(SHOW_ON_DISPLAY, {
        display: name ?? 'display',
        show: show ?? 'chat',
      }),
      { stopReason: 'toolUse' },
    )
  },
  replies: {
    [SHOW_ON_DISPLAY]: (output) => fauxAssistantMessage(output),
  },
}
