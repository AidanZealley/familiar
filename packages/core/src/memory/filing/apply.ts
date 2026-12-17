import * as schema from '@earendil-works/pi-schema'

import { defineTool } from '@earendil-works/pi-durable'
import type { Author } from '../../conversation/message.ts'
import { localDay } from '../../time.ts'
import { monthOf } from '../dates.ts'
import {
  clipText,
  dayOrUndefined,
  LIMITS,
  normalized,
  type JournalState,
  type MemoryState,
  type Note,
  type PageState,
  type Subject,
} from '../store.ts'
import { subjectLabel, type BatchMessage } from './batch.ts'

/**
 * Filing's one call, `file`, and how code applies it. A note or journal
 * line is kept only if its quote is in a person message of the batch, and
 * who said it and where are read from that message, never from the model.
 */

const evidence = {
  m: schema.arr(schema.int(), {
    description: 'The numbers of the messages it rests on.',
  }),
  quote: schema.str({
    description: 'Words copied exactly from one of those messages.',
  }),
}

/** What `file` takes: what a batch adds to notes and the journal. */
const fields = {
  subjects: schema.opt(
    schema.arr(
      schema.obj({
        name: schema.str(),
        kind: schema.oneOf(['person', 'topic']),
        line: schema.str({
          description: 'One line for the roster, such as "Maya\'s partner".',
        }),
      }),
      { description: 'New subjects, which notes then name by name.' },
    ),
  ),
  notes: schema.opt(
    schema.arr(
      schema.obj({
        subject: schema.str({
          description:
            "The page it goes on: an id, s…, or a new subject's name.",
        }),
        text: schema.str({
          description: `One statement, at most ${LIMITS.note} characters.`,
        }),
        since: schema.opt(
          schema.str({ description: 'When it became true, YYYY-MM-DD.' }),
        ),
        ...evidence,
        replaces: schema.opt(
          schema.arr(
            schema.obj({
              note: schema.str({ description: 'Its id, n….' }),
              still: schema.str({
                description:
                  'Everything it says that is still true, as one statement, including any reason or condition it gave; empty if nothing is.',
              }),
            }),
            { description: 'Notes this one makes out of date.' },
          ),
        ),
      }),
    ),
  ),
  journal: schema.opt(
    schema.arr(
      schema.obj({
        on: schema.str({ description: 'The day it happened, YYYY-MM-DD.' }),
        text: schema.str({
          description: `One line, at most ${LIMITS.line} characters.`,
        }),
        ...evidence,
      }),
    ),
  ),
}

export const FileArgs = schema.obj(fields)

/**
 * `FileArgs` with its one optional extra, a monitor candidate: offered only
 * to a Familiar with something to watch, so no other call changes.
 */
const WatchingFileArgs = schema.obj({
  ...fields,
  watch: schema.opt(
    schema.obj({
      about: schema.str({ description: 'A few words' }),
      quote: evidence.quote,
    }),
  ),
})

export type FileArgs = schema.Static<typeof WatchingFileArgs>

/**
 * Only receives its answer and ends the call; the pass applies it. With
 * `watching`, it also takes a monitor candidate.
 */
export const fileTool = (watching: boolean) =>
  defineTool({
    name: 'file',
    description:
      'Write what is worth keeping from these messages, all in one call. Call it with nothing if nothing is.',
    parameters: watching ? WatchingFileArgs : FileArgs,
    execute: async () => ({
      output: [{ type: 'text' as const, text: 'Received.' }],
      control: { terminate: true },
    }),
  })

/**
 * The message whose words hold `quote`, and who said them: one it cites,
 * else any other of the batch, since models often cite a neighbour.
 */
export function evidenceFor(
  messages: readonly BatchMessage[],
  m: readonly number[],
  quote: string,
): { message: BatchMessage; said: Author } | undefined {
  const words = normalized(quote ?? '')
  if (!words) {
    return undefined
  }
  const cited = messages.filter((each) => m?.includes(each.m))
  for (const message of new Set([...cited, ...messages])) {
    if (normalized(message.text).includes(words)) {
      return { message, said: message.author }
    }
    const shown = message.shown.find((line) =>
      normalized(line.text).includes(words),
    )
    if (shown) {
      return { message, said: shown.author }
    }
  }
  return undefined
}

/** Whether a note says `text`, give or take case and spacing. */
const saysSame = (text: string) => (note: Note) =>
  normalized(note.text) === normalized(text)

/** Keep unchanged notes in preference to rewrites that say the same thing. */
function reconcile(page: PageState, outdated: ReadonlyMap<string, string>) {
  if (!page.notes.some((note) => outdated.has(note.id))) {
    return false
  }
  const seen = new Set(
    page.notes
      .filter((note) => !outdated.has(note.id))
      .map((note) => normalized(note.text)),
  )
  page.notes = page.notes.filter((note) => {
    const still = outdated.get(note.id)
    if (still === undefined) {
      return true
    }
    const key = normalized(still)
    if (!key || seen.has(key)) {
      return false
    }
    seen.add(key)
    note.text = still
    return true
  })
  return true
}

/** Where applying reads and writes: a commit's documents, or plain maps in tests. */
export type FilingStore = {
  memory: MemoryState
  page(subject: string): Promise<PageState>
  /** A month's journal, `YYYY-MM`, listed in the index. */
  month(month: string): Promise<JournalState>
}

/** Why a proposed note was left out. */
export type RejectionReason = 'no evidence' | 'unknown subject' | 'empty text'

/** A proposed note left out: its index in the call's `notes`, and why. Holds no words of it. */
export type Rejection = { note: number; reason: RejectionReason }

/**
 * Says which proposed notes filing left out and why, by index alone, so a
 * report never carries what anyone said.
 */
export class FilingRejected extends Error {
  readonly rejected: readonly Rejection[]
  constructor(rejected: readonly Rejection[], proposed: number) {
    super(
      `Filing left out ${rejected.length} of ${proposed} proposed notes: ${rejected
        .map(({ note, reason }) => `notes[${note}] ${reason}`)
        .join(', ')}.`,
    )
    this.name = 'FilingRejected'
    this.rejected = rejected
  }
}

/**
 * Applies `args` from a batch of `messages` to `store`. A replaced note is
 * removed: it stays findable in the conversation it came from. One that
 * partly holds keeps its ID, source and who said it, and only loses the part
 * that doesn't. No page is left with two notes saying the same, whatever the
 * order of `args`. `pages` are those the call was shown, the only ones whose
 * notes it may replace. Returns the proposed notes it left out, and why; a
 * left-out note replaces nothing.
 */
export async function applyFiling(
  store: FilingStore,
  messages: readonly BatchMessage[],
  pages: readonly string[],
  args: FileArgs,
  { now, timeZone }: { now: number; timeZone: string },
) {
  const { memory } = store
  const dayOf = (message: BatchMessage) => localDay(message.at, timeZone)
  const named = (name: string) =>
    memory.subjects.find(
      (subject) => normalized(subject.name) === normalized(name),
    )
  /** As filing's input labels it, "s2 Rusty"; IDs are unique, so labels are. */
  const labelled = (ref: string) =>
    memory.subjects.find(
      (subject) => normalized(subjectLabel(subject)) === normalized(ref),
    )

  /**
   * The subject a note names, by ID, name or label, in that order, so a
   * name that looks like another's label still means its own. Made now if
   * it is one of the call's new ones.
   */
  const subjectFor = (ref: string): Subject | undefined => {
    const found =
      memory.subjects.find((subject) => subject.id === ref) ??
      named(ref) ??
      labelled(ref)
    const added = (args.subjects ?? []).find(
      (subject) => normalized(subject.name) === normalized(ref),
    )
    if (found || !added || !clipText(added.name, LIMITS.name)) {
      return found
    }
    const subject: Subject = {
      id: `s${memory.next.subject++}`,
      kind: added.kind === 'topic' ? 'topic' : 'person',
      name: clipText(added.name, LIMITS.name),
      line: clipText(added.line ?? '', LIMITS.subjectLine),
      changed: now,
      profiled: 0,
    }
    memory.subjects.push(subject)
    return subject
  }

  const rejected: Rejection[] = []
  const accepted = (args.notes ?? []).flatMap((op, note) => {
    const found = evidenceFor(messages, op.m, op.quote)
    const text = clipText(op.text ?? '', LIMITS.note)
    const reason: RejectionReason | undefined = !text
      ? 'empty text'
      : !found
        ? 'no evidence'
        : undefined
    // Resolved only for a note with evidence and text: a new subject is made
    // only when a note lands on it.
    const subject = reason ? undefined : subjectFor(op.subject ?? '')
    if (!found || !subject) {
      rejected.push({ note, reason: reason ?? 'unknown subject' })
      return []
    }
    return [{ op, found, subject, text }]
  })

  // Each note the call makes out of date, and what still holds of it: empty
  // when nothing does. A later empty `still` never undoes an earlier one.
  const outdated = new Map<string, string>()
  for (const { note, still } of accepted.flatMap(
    ({ op }) => op.replaces ?? [],
  )) {
    const text = clipText(still ?? '', LIMITS.note)
    if (text || !outdated.has(note)) {
      outdated.set(note, text)
    }
  }

  // A fact repeated on its own page keeps its original source.
  for (const { subject, text } of accepted) {
    const page = await store.page(subject.id)
    const known = page.notes.find(saysSame(text))
    if (known) {
      outdated.delete(known.id)
    }
  }

  // Finish all replacements first so a new note cannot duplicate a rewrite.
  for (const shown of pages) {
    if (reconcile(await store.page(shown), outdated)) {
      memory.subjects.find((each) => each.id === shown)!.changed = now
    }
  }

  for (const { op, found, subject, text } of accepted) {
    const page = await store.page(subject.id)
    // Already noted: that note keeps its source.
    if (page.notes.some(saysSame(text))) {
      continue
    }
    page.notes.push({
      id: `n${memory.next.note++}`,
      text,
      since: dayOrUndefined(op.since) ?? dayOf(found.message),
      quote: clipText(op.quote, LIMITS.quote),
      source: found.message.entry,
      saidBy: found.said,
      ...(found.message.room !== undefined && { room: found.message.room }),
    })
    subject.changed = now
  }

  for (const op of args.journal ?? []) {
    const found = evidenceFor(messages, op.m, op.quote)
    const text = clipText(op.text ?? '', LIMITS.line)
    if (!found || !text) {
      continue
    }
    const { message, said } = found
    const journal = await store.month(monthOf(dayOf(message)))
    journal.lines.push({
      exchange: message.entry,
      on: dayOrUndefined(op.on) ?? dayOf(message),
      text,
      quote: clipText(op.quote, LIMITS.quote),
      saidBy: said,
      ...(message.room !== undefined && { room: message.room }),
    })
  }
  return { rejected }
}
