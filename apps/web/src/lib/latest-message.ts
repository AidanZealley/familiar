import type {
  ImageRef,
  Question,
  RoomJobs,
  Transcript,
  TranscriptItem,
} from '@familiar-ai/client'
import type { Spec } from 'gencn'
import { shownCard } from '../components/chat/components/live-card/shown'

/** Something a Familiar shows beside its words. */
export type Media =
  | { kind: 'card'; spec: Spec; call: string }
  | { kind: 'pictures'; images: readonly ImageRef[] }

/** What a display shows of a chat: the newest thing its Familiar said. */
export type LatestMessage = {
  id: string
  /**
   * The message before it. A reply has the same one while it's written and once
   * it's posted, though its ID changes, so this says when a new message began.
   */
  after?: string
  /** As Markdown; empty when it only showed something. */
  text: string
  /** It's still being written. */
  live?: true
  media?: Media
}

type ReplyItem = Extract<TranscriptItem, { type: 'reply' }>

/** The log entry an item came from: a reply is one item for each it wrote. */
const entryOf = ({ id }: TranscriptItem) => id.split(':').slice(0, 2).join(':')

/** The last card or pictures in a reply. */
const mediaIn = (reply: readonly ReplyItem[]): Media | undefined => {
  const images = reply.flatMap((item) => item.images ?? [])
  if (images.length) {
    return { kind: 'pictures', images }
  }
  const call = reply
    .flatMap((item) => item.toolCalls)
    .findLast((call) => shownCard(call))
  return call && { kind: 'card', spec: shownCard(call)!.spec, call: call.id }
}

/** `familiar`'s replies and notices with anything to show, newest first. */
function* posted(
  items: readonly TranscriptItem[],
  familiar: number,
): Generator<LatestMessage> {
  // A reply's items all show as one message, found from its last.
  let entry: string | undefined
  for (const item of items.toReversed()) {
    if (item.type === 'notice' && item.familiar === familiar) {
      yield {
        id: item.id,
        // One that something's gone quiet is only a title.
        text: item.text || item.title,
        ...(item.picture && {
          media: { kind: 'pictures', images: [item.picture] },
        }),
      }
      continue
    }
    if (item.type !== 'reply' || item.familiar !== familiar || item.quiet) {
      continue
    }
    const id = entryOf(item)
    if (id === entry) {
      continue
    }
    entry = id
    if (item.error) {
      yield { id, text: "I couldn't answer that." }
      continue
    }
    const reply = items.filter(
      (other): other is ReplyItem =>
        other.type === 'reply' && entryOf(other) === id,
    )
    const text = reply.findLast((part) => part.text.trim())?.text ?? ''
    const media = mediaIn(reply)
    if (text || media) {
      yield { id, text, ...(media && { media }) }
    }
  }
}

/**
 * What `familiar` has waited longest for the person to answer, if anything:
 * for its reply, or for its background job, which has a title.
 */
export const waitingQuestion = (
  familiar: number,
  transcript?: Pick<Transcript, 'replying'>,
  jobs?: RoomJobs | null,
): { question: Question; job?: string } | undefined => {
  const asked = transcript?.replying.find((one) => one.familiar === familiar)
    ?.questions?.[0]
  const job = jobs?.[familiar]
  const jobAsked = job?.questions?.[0]
  if (job && jobAsked && !(asked && asked.at <= jobAsked.at)) {
    return { question: jobAsked, job: job.title }
  }
  return asked && { question: asked }
}

/**
 * The newest thing `familiar` said in `transcript`: a reply being written, else
 * its last reply or notice with anything to show. While it thinks, that's
 * still the one before. Undefined if it hasn't said anything.
 */
export const latestMessage = (
  { items, replying }: Pick<Transcript, 'items' | 'replying'>,
  familiar: number,
): LatestMessage | undefined => {
  const messages = posted(items, familiar)
  const now = replying.find((reply) => reply.familiar === familiar)
  if (now?.text) {
    return {
      id: 'live',
      after: messages.next().value?.id,
      text: now.text,
      live: true,
    }
  }
  const [message, before] = messages
  return message && { ...message, after: before?.id }
}
