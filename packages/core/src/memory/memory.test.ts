import type { Message, TranscriptContext } from '@earendil-works/pi-ai'
import type { EntryId } from '@earendil-works/pi-durable'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { expect, test, vi } from 'vitest'
import { scriptedModels } from '../models/scripted.ts'
import { fakeClock, testHost, TEST_ZONE, timeAt } from '../testing.ts'
import * as schema from '@earendil-works/pi-schema'
import { applyFiling, FileArgs, FilingRejected } from './filing/apply.ts'
import { BATCH_SIZE, related, type BatchMessage } from './filing/batch.ts'
import type { JournalState, MemoryState, PageState } from './store.ts'
import { datesIn } from './dates.ts'
import { createMemoryIndex, type MemoryView } from './view.ts'
import {
  noteOf,
  RECALL_HEADING,
  recallHits,
  recallIn,
  recallNote,
  withoutRecall,
  withoutRepeats,
} from './recall.ts'
import { keptExchanges } from './trim.ts'
import type { Decide } from '../workspace/decisions.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { onlyFamiliar, storageWith, withHarness } from './testing.ts'
import { keyOf, Memory, Pages } from './store.ts'
import { textOf } from '../conversation/message.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'

const said = (context: TranscriptContext) => JSON.stringify(context.messages)

test('messages are filed at night in one call, then each changed page gets its profile; forgetting removes a note and its profile', async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  const filing: string[] = []
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    models: scriptedModels((request) => {
      const input = said(request.context)
      if (input.includes('You keep the memory of')) {
        filing.push(input)
        const args: FileArgs = {
          subjects: [{ name: 'Grace', kind: 'person', line: "aidan's sister" }],
          notes: [
            {
              subject: 'Grace',
              text: 'Grace lives in Leeds.',
              m: [1],
              quote: 'Grace just moved to Leeds',
            },
            // Not in any message: thrown away.
            {
              subject: 'Grace',
              text: 'Grace is a nurse.',
              m: [1],
              quote: 'she nurses',
            },
          ],
        }
        return fauxAssistantMessage([fauxToolCall('file', args)], {
          stopReason: 'toolUse',
        })
      }
      if (input.includes('You write the profile')) {
        return fauxAssistantMessage('Lives in Leeds.')
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(host.workspace().wake().active).toBe(false))
  }
  const memory = () => host.familiar().memory
  const subjects = async () => {
    const watch = await memory().watch()
    await watch.stop()
    return watch.value!.subjects
  }

  await host.say('My sister Grace just moved to Leeds.')
  await idle()
  expect(filing).toHaveLength(0)

  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await idle()
  expect(filing).toHaveLength(1)
  expect(filing[0]).toContain('[m1] aidan, in a DM, Fri 2026-03-06 09:00:')
  expect(filing[0]).toContain('(Familiar: its reply, context only) Noted.')

  const grace = (await subjects()).find((subject) => subject.name === 'Grace')!
  const page = await memory().page(grace.id)
  expect(page).toMatchObject({
    profile: 'Lives in Leeds.',
    notes: [{ text: 'Grace lives in Leeds.', saidBy: { id: 'aidan' } }],
  })
  // Aidan's page was made by code; with no notes it needs no call.
  expect(await memory().section()).toContain('Grace (s2): aidan')

  await memory().forget(page.notes[0].id)
  expect(await memory().page(grace.id)).toEqual({ profile: '', notes: [] })
  await expect(memory().forget(page.notes[0].id)).rejects.toThrow('No note')
})

const message = (
  m: number,
  text: string,
  shown: BatchMessage['shown'] = [],
): BatchMessage => ({
  m,
  entry: (m * 10) as EntryId,
  author: { id: 'maya', name: 'Maya' },
  at: timeAt('2026-03-06 09:00'),
  text,
  shown,
})

test('applying keeps only what a quote supports, says who said it from the message, and replaces notes', async () => {
  const memory: MemoryState = {
    subjects: [
      {
        id: 's1',
        kind: 'person',
        name: 'Maya',
        person: 'maya',
        line: '',
        changed: 0,
        profiled: 0,
      },
    ],
    next: { subject: 2, note: 2 },
    months: [],
  }
  const pages = new Map<string, PageState>([
    [
      's1',
      {
        profile: '',
        notes: [
          {
            id: 'n1',
            text: 'Maya is vegetarian.',
            since: '2025-01-01',
            quote: 'vegetarian',
            source: 1 as EntryId,
            saidBy: { id: 'maya', name: 'Maya' },
          },
        ],
      },
    ],
  ])
  const months = new Map<string, JournalState>()
  const store = {
    memory,
    page: async (id: string) =>
      pages.get(id) ?? pages.set(id, { profile: '', notes: [] }).get(id)!,
    month: async (month: string) =>
      months.get(month) ?? months.set(month, { lines: [] }).get(month)!,
  }
  const { rejected } = await applyFiling(
    store,
    [
      message(1, 'I eat fish again now.'),
      message(2, 'What do you think of this?', [
        {
          author: { id: 'theo', name: 'Theo' },
          text: 'I ran the Leeds 10k yesterday',
        },
      ]),
    ],
    ['s1'],
    {
      subjects: [
        { name: 'Theo', kind: 'person', line: '' },
        { name: 'Nobody', kind: 'topic', line: '' },
      ],
      notes: [
        {
          subject: 's1',
          text: 'Maya eats fish.',
          m: [1],
          quote: 'eat fish again',
          // As a call made before \`still\` was required may have it.
          replaces: [{ note: 'n1' } as { note: string; still: string }],
        },
        {
          subject: 's1',
          text: 'Maya likes jazz.',
          m: [1],
          quote: 'I love jazz',
        },
      ],
      journal: [
        {
          on: '2026-03-05',
          text: 'Theo ran the Leeds 10k.',
          m: [1],
          quote: 'Leeds 10k',
        },
      ],
    },
    { now: 5, timeZone: TEST_ZONE },
  )
  expect(pages.get('s1')!.notes.map((note) => note.text)).toEqual([
    'Maya eats fish.',
  ])
  expect(rejected).toEqual([{ note: 1, reason: 'no evidence' }])
  // A subject is made only when a note lands on it.
  expect(memory.subjects.map((subject) => subject.name)).toEqual(['Maya'])
  // Found in the room line shown with message 2, so it is Theo's words.
  expect(months.get('2026-03')!.lines).toMatchObject([
    { exchange: 20, on: '2026-03-05', saidBy: { id: 'theo' } },
  ])
})

test('every replaced note says what of it still holds, if only nothing', () => {
  const valid = schema.compile(FileArgs).check
  const note = { subject: 's1', text: 'Maya eats fish.', m: [1], quote: 'fish' }
  expect(valid({ notes: [{ ...note, replaces: [{ note: 'n1' }] }] })).toBe(
    false,
  )
  expect(
    valid({ notes: [{ ...note, replaces: [{ note: 'n1', still: '' }] }] }),
  ).toBe(true)
})

test('a note may name its page as filing is shown it, "s2 Rusty", but only by its own ID and name', async () => {
  const subject = (id: string, name: string) => ({
    id,
    kind: 'topic' as const,
    name,
    line: '',
    changed: 0,
    profiled: 0,
  })
  const memory: MemoryState = {
    subjects: [subject('s1', 'Maya'), subject('s2', 'Rusty')],
    next: { subject: 3, note: 3 },
    months: [],
  }
  const known = (id: string, text: string) => ({
    id,
    text,
    since: '2026-03-03',
    quote: text,
    source: 1 as EntryId,
    saidBy: { id: 'maya', name: 'Maya' },
  })
  const pages: Record<string, PageState> = {
    s1: { profile: '', notes: [] },
    s2: {
      profile: '',
      notes: [
        known('n1', 'Rusty is an old Mazda track car.'),
        known('n2', 'Rusty gets damp, so Aidan keeps the dehumidifier in it.'),
      ],
    },
  }
  const quote =
    "I've brought the dehumidifier back into the conservatory for good."
  // Filing's own proposal from an eval run, which it once left out.
  const proposed = {
    subject: 's2 Rusty',
    text: 'Rusty gets damp, but Aidan no longer keeps the dehumidifier in it.',
    since: '2026-03-06',
    m: [1],
    quote,
    replaces: [{ note: 'n2', still: 'Rusty gets damp.' }],
  }
  const { rejected } = await applyFiling(
    {
      memory,
      page: async (id) => pages[id]!,
      month: async () => ({ lines: [] }),
    },
    [message(1, quote)],
    ['s1', 's2'],
    {
      notes: [
        proposed,
        // A label whose ID and name don't belong together names nothing.
        { ...proposed, subject: 's1 Rusty', replaces: [] },
        { ...proposed, subject: 's9 Rusty', replaces: [] },
      ],
    },
    { now: 5, timeZone: TEST_ZONE },
  )
  expect(rejected).toEqual([
    { note: 1, reason: 'unknown subject' },
    { note: 2, reason: 'unknown subject' },
  ])
  expect(pages.s1.notes).toEqual([])
  expect(pages.s2.notes.map((note) => [note.id, note.text])).toEqual([
    ['n1', 'Rusty is an old Mazda track car.'],
    ['n2', 'Rusty gets damp.'],
    ['n3', proposed.text],
  ])
  // Accepting it can't add what it never said: where the dehumidifier went.
  expect(
    pages.s2.notes.some((note) => note.text.includes('conservatory')),
  ).toBe(false)
})

test('a replaced note keeps what still holds and its source, and one already noted is never lost', async () => {
  const theo = { id: 'theo', name: 'Theo' }
  const note = (id: string, text: string) => ({
    id,
    text,
    since: '2026-01-01',
    quote: text,
    source: 1 as EntryId,
    saidBy: theo,
  })
  const subject = (id: string, name: string) => ({
    id,
    kind: 'topic' as const,
    name,
    line: '',
    changed: 0,
    profiled: 0,
  })
  const pages: Record<string, PageState> = {
    s1: {
      profile: '',
      notes: [
        note('n1', 'The van holds the tent and the stove.'),
        note('n2', 'The tent is damp in the van.'),
      ],
    },
    s2: { profile: '', notes: [note('n3', 'The tent is in the attic.')] },
    s3: { profile: '', notes: [note('n4', 'The tent is in the van.')] },
  }
  const memory: MemoryState = {
    subjects: [
      subject('s1', 'Van'),
      subject('s2', 'House'),
      subject('s3', 'Tent'),
    ],
    next: { subject: 4, note: 5 },
    months: [],
  }
  const evidence = { m: [1], quote: 'put the tent back in the attic' }
  await applyFiling(
    {
      memory,
      page: async (id) => pages[id]!,
      month: async () => ({ lines: [] }),
    },
    [message(1, 'I put the tent back in the attic.')],
    // The tent's own page wasn't shown, so its note can't be replaced.
    ['s1', 's2'],
    {
      notes: [
        {
          subject: 's2',
          text: 'The tent is in the attic.',
          ...evidence,
          // Both stale notes go, though the new one is already there.
          replaces: [
            { note: 'n1', still: '' },
            { note: 'n2', still: '' },
            { note: 'n3', still: '' },
            { note: 'n4', still: '' },
          ],
        },
        {
          subject: 's2',
          text: 'The attic stores camping gear.',
          ...evidence,
          replaces: [{ note: 'n1', still: 'The van holds the stove.' }],
        },
        {
          subject: 's2',
          text: 'The stove is in the attic.',
          m: [1],
          quote: 'I moved the stove too.',
          // A rejected suggestion cannot rewrite a valid replacement.
          replaces: [{ note: 'n1', still: 'The van is empty.' }],
        },
      ],
    },
    { now: 5, timeZone: TEST_ZONE },
  )
  expect(pages.s1.notes).toEqual([
    {
      ...note('n1', 'The van holds the tent and the stove.'),
      text: 'The van holds the stove.',
    },
  ])
  expect(pages.s2.notes).toEqual([
    note('n3', 'The tent is in the attic.'),
    expect.objectContaining({ text: 'The attic stores camping gear.' }),
  ])
  expect(pages.s3.notes).toHaveLength(1)
  expect(memory.subjects[0].changed).toBe(5)
})

test('what still holds of a replaced note is never noted twice, in any order', async () => {
  const theo = { id: 'theo', name: 'Theo' }
  const note = (id: string, text: string) => ({
    id,
    text,
    since: '2026-01-01',
    quote: text,
    source: 1 as EntryId,
    saidBy: theo,
  })
  const subject = (id: string, name: string) => ({
    id,
    kind: 'topic' as const,
    name,
    line: '',
    changed: 0,
    profiled: 0,
  })
  const evidence = { m: [1], quote: 'moved the tent up to the attic' }
  const WRENCH = 'The van holds the wrench.'
  /** Files `notes` against a van page holding `van`, and returns both pages. */
  const file = async (
    van: PageState['notes'],
    notes: NonNullable<FileArgs['notes']>,
  ) => {
    const pages: Record<string, PageState> = {
      s1: { profile: '', notes: van },
      s2: { profile: '', notes: [] },
    }
    await applyFiling(
      {
        memory: {
          subjects: [subject('s1', 'Van'), subject('s2', 'House')],
          next: { subject: 3, note: 10 },
          months: [],
        },
        page: async (id) => pages[id]!,
        month: async () => ({ lines: [] }),
      },
      [message(1, "I've moved the tent up to the attic.")],
      ['s1', 's2'],
      { notes },
      { now: 5, timeZone: TEST_ZONE },
    )
    return pages
  }
  const restates = { subject: 's1', text: WRENCH, ...evidence }
  const attic = {
    subject: 's2',
    text: 'The tent is in the attic.',
    ...evidence,
    replaces: [{ note: 'n1', still: WRENCH }],
  }
  const tentAndWrench = () => [
    note('n1', 'The van holds the tent and the wrench.'),
  ]

  // The new note restating what still holds comes first or last: either
  // way the old note keeps it, with its source.
  for (const notes of [
    [restates, attic],
    [attic, restates],
  ]) {
    const pages = await file(tentAndWrench(), notes)
    expect(pages.s1.notes).toEqual([{ ...tentAndWrench()[0], text: WRENCH }])
    expect(pages.s2.notes).toEqual([
      expect.objectContaining({ text: 'The tent is in the attic.' }),
    ])
  }

  // A note the page keeps already says it: that one stays as it was.
  const kept = await file(
    [...tentAndWrench(), note('n2', 'The van holds  the WRENCH.')],
    [attic],
  )
  expect(kept.s1.notes).toEqual([note('n2', 'The van holds  the WRENCH.')])

  // The note that said it is itself rewritten, so the fact moves, not goes.
  const moved = await file(
    [...tentAndWrench(), note('n2', WRENCH)],
    [
      attic,
      {
        subject: 's2',
        text: 'The wrench is in the attic too.',
        ...evidence,
        replaces: [{ note: 'n2', still: 'The van once held the wrench.' }],
      },
    ],
  )
  expect(moved.s1.notes.map(({ id, text }) => [id, text])).toEqual([
    ['n1', WRENCH],
    ['n2', 'The van once held the wrench.'],
  ])

  // Two notes rewritten to the same: the first keeps it.
  const both = await file(
    [...tentAndWrench(), note('n2', 'The van holds the wrench and the jack.')],
    [
      attic,
      {
        subject: 's2',
        text: 'The jack is in the attic.',
        ...evidence,
        replaces: [{ note: 'n2', still: WRENCH }],
      },
    ],
  )
  expect(both.s1.notes.map(({ id, text }) => [id, text])).toEqual([
    ['n1', WRENCH],
  ])
})

test('filing is shown pages search finds, each message its best before any gets a second', () => {
  const index = createMemoryIndex(TEST_ZONE)
  const subjects = Array.from({ length: 2 * BATCH_SIZE }, (_, i) => ({
    id: `s${i}`,
    kind: 'topic' as const,
    name: `Place ${i}`,
    line: '',
    changed: 0,
    profiled: 0,
  }))
  index.setMemory({ subjects, next: { subject: 99, note: 99 }, months: [] })
  subjects.forEach(({ id }, i) =>
    index.setPage(id, {
      profile: '',
      notes: [
        {
          id: `n${i}`,
          // Two pages for each number, the first the better match.
          text: `${i % 2 ? 'Somewhere else entirely holds' : 'Holds'} crate ${1000 + Math.floor(i / 2)}.`,
          since: '2026-01-01',
          quote: '',
          source: 1 as EntryId,
          saidBy: { id: 'maya', name: 'Maya' },
        },
      ],
    }),
  )
  const messages = Array.from({ length: BATCH_SIZE }, (_, i) =>
    message(i + 1, `I sold ${1000 + i}.`),
  )
  expect(related(index, messages, [], 0)).toEqual(
    subjects.filter((_, i) => i % 2 === 0).map(({ id }) => id),
  )
  expect(related(index, [messages[0]!], ['s0'], 0)).toEqual(['s1'])
  expect(related(index, [message(1, 'Can you?')], [], 0)).toEqual([])
})

test('a message replaces a note on the page of something it never names', async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  const filing: string[] = []
  const file = (args: FileArgs) =>
    fauxAssistantMessage([fauxToolCall('file', args)], {
      stopReason: 'toolUse',
    })
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    models: scriptedModels((request) => {
      const input = said(request.context)
      if (input.includes('You keep the memory of')) {
        filing.push(input)
        return filing.length === 1
          ? file({
              subjects: [
                { name: 'Rusty', kind: 'topic', line: 'The track car' },
              ],
              notes: [
                {
                  subject: 'Rusty',
                  text: 'Rusty has the dehumidifier in it.',
                  m: [1],
                  quote: 'the dehumidifier is in Rusty',
                },
              ],
            })
          : file({
              notes: [
                {
                  subject: 's1',
                  text: 'Keeps the dehumidifier in the conservatory.',
                  m: [1],
                  quote: 'brought the dehumidifier into the conservatory',
                  replaces: [{ note: 'n1', still: '' }],
                },
              ],
            })
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(host.workspace().wake().active).toBe(false))
  }
  await host.say('For now the dehumidifier is in Rusty, my track car.')
  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await idle()
  await host.say("I've brought the dehumidifier into the conservatory.")
  clock.advanceTo(timeAt('2026-03-08 04:00'))
  await idle()

  expect(filing[1]).toContain('Rusty has the dehumidifier in it.')
  const { memory } = host.familiar()
  expect((await memory.page('s2')).notes).toEqual([])
  expect((await memory.page('s1')).notes).toMatchObject([
    { text: 'Keeps the dehumidifier in the conservatory.' },
  ])
})

test('filing reports the notes it leaves out by index and reason, and a left-out note replaces nothing', async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  const reports: unknown[] = []
  let calls = 0
  const file = (args: FileArgs) =>
    fauxAssistantMessage([fauxToolCall('file', args)], {
      stopReason: 'toolUse',
    })
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    onReport: ({ error }) => reports.push(error),
    models: scriptedModels((request) => {
      if (!said(request.context).includes('You keep the memory of')) {
        return fauxAssistantMessage('Noted.')
      }
      calls++
      return calls === 1
        ? file({
            subjects: [{ name: 'Rusty', kind: 'topic', line: 'The track car' }],
            notes: [
              {
                subject: 'Rusty',
                text: 'Rusty has the dehumidifier in it.',
                m: [1],
                quote: 'the dehumidifier is in Rusty',
              },
            ],
          })
        : file({
            notes: [
              {
                // Never declared in `subjects`.
                subject: 'Dehumidifier',
                text: 'The dehumidifier is in the conservatory.',
                m: [1],
                quote: 'brought the dehumidifier into the conservatory',
                replaces: [{ note: 'n1', still: '' }],
              },
              {
                subject: 's1',
                text: '  ',
                m: [1],
                quote: 'brought the dehumidifier into the conservatory',
              },
              {
                subject: 's1',
                text: 'The dehumidifier is in the conservatory.',
                m: [1],
                quote: 'carried it to the conservatory',
                replaces: [{ note: 'n1', still: '' }],
              },
            ],
          })
    }),
  })
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(host.workspace().wake().active).toBe(false))
  }
  await host.say('For now the dehumidifier is in Rusty, my track car.')
  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await idle()
  await host.say("I've brought the dehumidifier into the conservatory.")
  clock.advanceTo(timeAt('2026-03-08 04:00'))
  await idle()

  expect(calls).toBe(2)
  const { memory } = host.familiar()
  // s1 is Aidan's page; Rusty's keeps the note no accepted one replaced.
  expect((await memory.page('s2')).notes).toMatchObject([
    { id: 'n1', text: 'Rusty has the dehumidifier in it.' },
  ])
  expect((await memory.page('s1')).notes).toEqual([])
  const rejected = reports.filter((each) => each instanceof FilingRejected)
  expect(rejected).toHaveLength(1)
  expect(rejected[0]!.rejected).toEqual([
    { note: 0, reason: 'unknown subject' },
    { note: 1, reason: 'empty text' },
    { note: 2, reason: 'no evidence' },
  ])
  // Indexes and reasons alone: nothing anyone said.
  expect(rejected[0]!.message).toBe(
    'Filing left out 3 of 3 proposed notes: notes[0] unknown subject, notes[1] empty text, notes[2] no evidence.',
  )
})

test('search finds an exchange by its journal lines and their days, and a note by its subject', () => {
  const index = createMemoryIndex(TEST_ZONE)
  const at = timeAt('2026-03-06 09:00')
  index.addExchange({
    id: 'x1',
    at,
    text: 'Had a great time at the weekend.',
    input: 'Had a great time at the weekend.',
    last: 2 as EntryId,
  })
  index.addExchange({
    id: 'x3',
    at,
    text: 'Lunch was fine.',
    input: 'Lunch was fine.',
    last: 4 as EntryId,
  })
  index.setMonth('2026-03', {
    lines: [
      {
        exchange: 1 as EntryId,
        on: '2026-02-14',
        text: 'Aidan went climbing in the Peak District.',
        quote: 'great time',
        saidBy: { id: 'aidan', name: 'aidan' },
      },
    ],
  })
  index.setMemory({
    subjects: [
      {
        id: 's1',
        kind: 'person',
        name: 'Grace',
        line: '',
        changed: 0,
        profiled: 0,
      },
    ],
    next: { subject: 2, note: 2 },
    months: ['2026-03'],
  })
  index.setPage('s1', {
    profile: '',
    notes: [
      {
        id: 'n1',
        text: 'Lives in Leeds.',
        since: '2026-03-06',
        quote: 'Leeds',
        source: 3 as EntryId,
        saidBy: { id: 'aidan', name: 'aidan' },
      },
    ],
  })
  const ids = (query: string, ranges?: { start: string; end: string }[]) =>
    index
      .search(query, { now: at, ranges })
      .map((hit) => (hit.kind === 'exchange' ? hit.exchange.id : hit.note.id))

  expect(ids('climbing')).toEqual(['x1'])
  expect(ids('', [{ start: '2026-02-14', end: '2026-02-14' }])).toEqual(['x1'])
  expect(ids('climbing', [{ start: '2026-01-01', end: '2026-01-31' }])).toEqual(
    [],
  )
  expect(ids('where does Grace live')).toEqual(['n1'])
})

test('recall is delivered with its message and kept, so every request extends the last, from turn to turn', async () => {
  const storage = await storageWith(['Grace', "aidan's sister"])
  await withHarness(storage, (harness) =>
    harness.commit(async (tx) => {
      const familiar = await onlyFamiliar(tx)
      const [grace] = (await tx.doc(Memory, String(familiar), null)).subjects
      ;(await tx.doc(Pages, keyOf(familiar, grace.id), null)).notes.push({
        id: 'n1',
        text: 'Grace lives in Leeds.',
        since: '2026-03-01',
        quote: 'Grace just moved to Leeds',
        source: 1 as EntryId,
        saidBy: { id: 'aidan', name: 'aidan' },
      })
    }, BACKGROUND_CONTEXT),
  )
  const requests: TranscriptContext[] = []
  const host = await testHost({
    storage,
    models: scriptedModels((request) => {
      requests.push(request.context)
      // A tool loop: the input's first request calls a tool, the next answers.
      return request.type === 'message' && request.text.includes('Grace')
        ? fauxAssistantMessage([fauxToolCall('current_time', {})], {
            stopReason: 'toolUse',
          })
        : fauxAssistantMessage('Noted.')
    }),
  })

  await host.say('Where does Grace live?')
  const input = requests[0]!.messages.at(-1)!
  expect(recallIn(input)).toContain('Grace lives in Leeds.')
  expect(textOf(withoutRecall(input))).toContain('Where does Grace live?')

  // Recalled the same, so the request leaves its note out as a repeat.
  await host.say('And Grace is happy there?')
  expect(textOf(requests[2]!.messages.at(-1)!)).toContain('Grace is happy')
  expect(recallIn(requests[2]!.messages.at(-1)!)).toBeNull()
  // Byte for byte, so a provider's cache entry at each one's end serves the next.
  for (const [earlier, later] of requests
    .slice(1)
    .map((r, i) => [requests[i]!, r])) {
    expect(
      JSON.stringify(later!.messages.slice(0, earlier!.messages.length)),
    ).toBe(JSON.stringify(earlier!.messages))
  }
  expect(requests).toHaveLength(4)
})

test('a request leaves out recall items an earlier note in it shows word for word, until compaction takes that note away', () => {
  const asked = (text: string, ...note: string[]): Message => ({
    role: 'user',
    content: [
      { type: 'text', text },
      ...(note.length
        ? [
            {
              type: 'text' as const,
              text: [`${RECALL_HEADING}: …`, ...note].join('\n'),
            },
          ]
        : []),
    ],
    timestamp: 0,
  })
  const leeds =
    'n1, about Grace (s1), since 2026-03-01, said by aidan in a DM: Grace lives in Leeds.'
  const moved = [
    'x4, 2026-03-01 09:00, aidan in a DM: Grace just moved to Leeds…',
    '  Journal, on 2026-03-01: Grace moved to Leeds.',
  ]
  const first = asked('Where does Grace live?', leeds, ...moved)
  const second = asked(
    'Does Grace climb in Leeds?',
    'Other matches:',
    leeds,
    ...moved,
    // The same exchange, at another place in it: not a repeat.
    'x4, 2026-03-01 09:00, aidan in a DM: …she found a climbing wall.',
  )
  const third = asked('Is Grace well?', leeds)
  const fourth = asked('Thanks.')

  const request = withoutRepeats([first, second, third, fourth])!
  expect(request[0]).toBe(first)
  expect(recallIn(request[1]!)).toBe(
    [
      `${RECALL_HEADING}: … 2 of them are already in earlier recall notes above, so not repeated here.`,
      'Other matches:',
      'x4, 2026-03-01 09:00, aidan in a DM: …she found a climbing wall.',
    ].join('\n'),
  )
  expect(request[2]).toEqual(withoutRecall(third))
  // Each request extends the last.
  expect(withoutRepeats([first, second, third])).toEqual(request.slice(0, 3))
  // Compaction summarised the first away: the second shows in full.
  expect(withoutRepeats([second, third])![0]).toBe(second)
})

test('days counted back from today become the days they name, give or take', () => {
  // A Thursday.
  const today = '2023-03-09'
  const days = (text: string) =>
    datesIn(text, today).map(({ start, end }) => `${start}..${end}`)
  expect(days('What did I buy 10 days ago?')).toEqual([
    '2023-02-26..2023-02-28',
  ])
  expect(days('the event two weeks ago')).toEqual(['2023-02-20..2023-02-26'])
  expect(days('jewelry last Saturday')).toEqual(['2023-03-04..2023-03-04'])
  expect(days('the past weekend')).toEqual([
    '2023-03-05..2023-03-05',
    '2023-03-04..2023-03-04',
  ])
  expect(days('yesterday')).toEqual(['2023-03-08..2023-03-08'])
  expect(days('last week')).toEqual(['2023-02-24..2023-03-08'])
  expect(days('last month')).toEqual(['2023-02-01..2023-02-28'])
  expect(days('I may go in a few days')).toEqual([])
})

test("recall shows what's on the days a message names apart from other matches", () => {
  const index = createMemoryIndex(TEST_ZONE)
  const exchange = (id: string, when: string, input: string, last: number) =>
    index.addExchange({
      id,
      at: timeAt(when),
      text: input,
      input,
      last: last as EntryId,
    })
  exchange('x1', '2026-03-02 09:00', 'I fixed the flat on my mountain bike.', 2)
  exchange('x3', '2026-03-07 09:00', 'Took the road bike in for a service.', 4)
  exchange('x5', '2026-03-07 10:00', 'Then lunch with Grace.', 6)
  // An older fact that still holds is no answer for those days.
  index.setMemory({
    subjects: [
      {
        id: 's1',
        kind: 'person',
        name: 'Me',
        line: '',
        changed: 0,
        profiled: 0,
      },
    ],
    next: { subject: 2, note: 2 },
    months: [],
  })
  index.setPage('s1', {
    profile: '',
    notes: [
      {
        id: 'n1',
        text: 'Owns a mountain bike and fixes it themselves.',
        since: '2026-02-01',
        quote: 'mountain bike',
        source: 1 as EntryId,
        saidBy: { id: 'me', name: 'me' },
      },
    ],
  })
  // Out of view, as after a compaction.
  const view = { ...index, viewStart: () => 10 as EntryId } as MemoryView
  const note = recallNote(
    view,
    'Which bike did I fix last Saturday?',
    timeAt('2026-03-10 09:00'),
    { rooms: {} },
    TEST_ZONE,
  )!
  const [matching, rest] = note.split('Also said on those days:')
  const [also, others] = rest!.split('Other matches:')
  expect(matching).toContain(
    'On or near the days the message names (2026-03-07), matching it:',
  )
  expect(matching).toContain('road bike')
  expect(matching).not.toContain('mountain bike')
  expect(also).toContain('lunch with Grace')
  expect(others).toContain('I fixed the flat on my mountain bike')
  expect(others).toContain('Owns a mountain bike')
})

test("the decision model leaves out exchanges it judges won't help, past search's best; without a full judgment, none are", async () => {
  const index = createMemoryIndex(TEST_ZONE)
  for (let i = 1; i <= 8; i++) {
    index.addExchange({
      id: `x${i}`,
      at: timeAt(`2026-03-0${i} 09:00`),
      text: `Bike ride number ${i}.`,
      input: `Bike ride number ${i}.`,
      last: (i * 2) as EntryId,
    })
  }
  const view = { ...index, viewStart: () => 100 as EntryId } as MemoryView
  const now = timeAt('2026-03-10 09:00')
  const familiar = 1 as FamiliarId
  const found = recallHits(view, 'bike ride', now, TEST_ZONE)
  const ids = found.exchanges.map((hit) =>
    hit.kind === 'exchange' ? hit.exchange.id : '',
  )
  expect(ids).toHaveLength(8)
  // Likely to help: the last one search ranks, and no other past its top 5.
  const judging = (skip?: string) =>
    vi.fn<Decide>(async ({ questions }) =>
      Object.fromEntries(
        Object.keys(questions)
          .filter((id) => id !== skip)
          .map((id) => [
            id,
            { type: 'bool', probability: id === ids[7] ? 0.9 : 0.02 },
          ]),
      ),
    )
  const decide = judging()
  const keep = await keptExchanges(decide, familiar, found, now, TEST_ZONE)
  expect(decide).toHaveBeenCalledOnce()
  const note = noteOf(found, { rooms: {} }, TEST_ZONE, keep)!
  for (const id of [...ids.slice(0, 5), ids[7]!]) {
    expect(note).toContain(`${id},`)
  }
  for (const id of ids.slice(5, 7)) {
    expect(note).not.toContain(`${id},`)
  }
  expect(note).toContain('the best 6 of 8 matches')

  for (const failed of [
    vi.fn<Decide>(async () => undefined),
    judging(ids[6]),
  ]) {
    expect(
      await keptExchanges(failed, familiar, found, now, TEST_ZONE),
    ).toBeUndefined()
  }
})

test('recall finds only a few scheduled runs, and nothing for a message with no words to search on', () => {
  const index = createMemoryIndex(TEST_ZONE)
  for (let i = 1; i <= 10; i++) {
    const text =
      i === 10 ? 'The dehumidifier is in the car.' : 'Check the dehumidifier.'
    index.addExchange({
      id: `x${i}`,
      at: timeAt('2026-03-01 09:00') + i,
      ...(i < 10 && { scheduled: true as const }),
      text,
      input: text,
      last: (i * 2) as EntryId,
    })
  }
  const view = { ...index, viewStart: () => 100 as EntryId } as MemoryView
  const noteFor = (query: string) =>
    recallNote(
      view,
      query,
      timeAt('2026-03-10 09:00'),
      { rooms: {} },
      TEST_ZONE,
    )
  const note = noteFor('Is the dehumidifier on?')!
  expect(note).toContain('the best 4 of 10 matches')
  expect(note).toContain('x10,')
  expect(noteFor('Can you?')).toBeNull()
})

test('a long exchange is recalled with what was said to the Familiar, even when only its reply matches', () => {
  const index = createMemoryIndex(TEST_ZONE)
  const input = 'I planted twelve saplings today.'
  index.addExchange({
    id: 'x1',
    at: timeAt('2026-03-01 09:00'),
    text: `${input}\n${'Well done. '.repeat(100)}Mulch keeps tomatoes moist.`,
    input,
    last: 2 as EntryId,
  })
  const view = { ...index, viewStart: () => 10 as EntryId } as MemoryView
  const note = recallNote(
    view,
    'How are the tomatoes?',
    timeAt('2026-03-10 09:00'),
    { rooms: {} },
    TEST_ZONE,
  )
  expect(note).toContain(input)
  expect(note).toContain('Mulch keeps tomatoes moist.')
})

test('when the decision model rates every exchange helpful, only the likeliest are kept', async () => {
  const index = createMemoryIndex(TEST_ZONE)
  for (let i = 1; i <= 30; i++) {
    index.addExchange({
      id: `x${i}`,
      at: timeAt('2026-03-01 09:00') + i,
      text: `Bike ride number ${i}.`,
      input: `Bike ride number ${i}.`,
      last: (i * 2) as EntryId,
    })
  }
  const view = { ...index, viewStart: () => 100 as EntryId } as MemoryView
  const now = timeAt('2026-03-10 09:00')
  const found = recallHits(view, 'bike ride', now, TEST_ZONE)
  // The further down search ranks one, the likelier it is to help.
  const decide: Decide = async ({ questions }) =>
    Object.fromEntries(
      Object.keys(questions).map((id, rank) => [
        id,
        { type: 'bool', probability: 0.5 + rank / 100 },
      ]),
    )
  const keep = await keptExchanges(
    decide,
    1 as FamiliarId,
    found,
    now,
    TEST_ZONE,
  )
  expect(keep).toEqual(
    new Set([...found.exchanges.slice(0, 5), ...found.exchanges.slice(-12)]),
  )
})
