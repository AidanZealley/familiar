import * as schema from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { RoomRegistry } from '../../rooms/rooms.ts'
import { weekdayMinute } from '../../time.ts'
import { placeOf } from '../exchanges.ts'
import type { BatchMessage } from './batch.ts'

/**
 * The candidate call: after a batch is filed, one small call, only for a
 * Familiar with something to watch, proposes at most one monitor candidate
 * from the same messages. Apart from filing, so filing's own call is the
 * same for every Familiar.
 */

export const candidateInstructions = (name: string) =>
  `You look out for the people ${name}, an assistant, works with. ${name} can read the things listed under "What ${name} can watch". You're given messages people sent.

If one shows a person clearly cares about the ongoing state of something ${name} can read, such as a tank that fills, a print under way or a door left open, and would want to hear when it changes, call \`watch_candidate\` once: what to keep an eye on, in a few words, and a quote copied exactly from their message. Never for what ${name} watches already or was stopped from watching, a question about how something is now, or a request that was simply carried out. Most messages have none: then answer "none".`

/** The candidate call's input: the batch's people's messages and what can be watched. */
export function renderCandidate(
  messages: readonly BatchMessage[],
  watching: string,
  {
    rooms,
    name,
    timeZone,
  }: { rooms: Readonly<RoomRegistry>; name: string; timeZone: string },
) {
  return [
    'Messages, oldest first:',
    ...messages.map(
      (message) =>
        `${message.author.name}, in ${placeOf(rooms, message.room)}, ${weekdayMinute(message.at, timeZone)}: ${message.text}`,
    ),
    '',
    `What ${name} can watch:`,
    watching,
  ].join('\n')
}

/** Only receives the candidate and ends the call. */
export const watchTool = defineTool({
  name: 'watch_candidate',
  description: 'The one thing a person would want watched.',
  parameters: schema.obj({
    about: schema.str({ description: 'A few words' }),
    quote: schema.str({ description: 'Copied exactly from their message.' }),
  }),
  execute: async () => ({
    output: [{ type: 'text' as const, text: 'Received.' }],
    control: { terminate: true },
  }),
})
