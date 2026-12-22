import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { demoMailbox } from '../mailbox.ts'
import { offeredTools, type Scenario } from './scenario.ts'

const call = (name: string, args: Record<string, string> = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

const { address, password, server, port } = demoMailbox

const setUp = `I have no mailbox yet. In my settings, under **Email**, turn it on and save:

- Email address: \`${address}\`
- IMAP server: \`${server}\`, port \`${port}\`
- Password: \`${password}\`

Then ask me again.`

/** Reads the newest email in the Familiar's mailbox, or says how to give it the demo's. */
export const email: Scenario = {
  start: (context) =>
    offeredTools(context).includes('find_emails')
      ? call('find_emails')
      : fauxAssistantMessage(setUp),
  replies: {
    find_emails: (output) => {
      const id = /^(\d\S+) \| /m.exec(output)?.[1]
      return id
        ? call('read_email', { id })
        : fauxAssistantMessage(
            output.startsWith('You have no mailbox') ? setUp : output,
          )
    },
    read_email: (output) =>
      fauxAssistantMessage(`My newest email:\n\n\`\`\`\n${output}\n\`\`\``),
  },
}
