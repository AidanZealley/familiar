import type { FamiliarSummary, RoomPreview } from '@familiar-ai/client'
import { describe, expect, it, vi } from 'vitest'
import { latestFirst, plainText, previewOf } from './workspace'

// Without the app's workspace connection, which opens on import.
vi.mock('./familiar', () => ({}))

const ada = { id: 1, name: 'Ada' } as FamiliarSummary
const at = 0
const entry = 1 as RoomPreview['entry']

describe('previewOf', () => {
  it('names who said it, the person as You, and a Familiar by its name now', () => {
    const me = { id: 'me', name: 'Sam' }
    expect(
      previewOf(
        { kind: 'message', author: me, text: 'Hi', at, entry },
        [ada],
        'me',
      ),
    ).toEqual({ by: 'You', text: 'Hi' })
    expect(
      previewOf(
        { kind: 'message', author: me, text: 'Hi', at, entry },
        [ada],
        'other',
      ),
    ).toEqual({ by: 'Sam', text: 'Hi' })
    // Images alone still read as something, after their icon.
    expect(
      previewOf(
        { kind: 'message', author: me, text: '', images: 2, at, entry },
        [ada],
        'me',
      ),
    ).toEqual({ by: 'You', images: 2, text: 'Images' })
    expect(
      previewOf(
        {
          kind: 'reply',
          familiar: ada.id,
          name: 'Old name',
          outcome: 'answered',
          text: 'Sure',
          at,
          entry,
        } as RoomPreview,
        [ada],
        'me',
      ).text,
    ).toBe('Ada: Sure')
  })

  it("leaves a DM's Familiar unnamed, since the row is titled with it", () => {
    const reply = (outcome: 'answered' | 'failed', text: string) =>
      previewOf(
        {
          kind: 'reply',
          familiar: ada.id,
          outcome,
          text,
          at,
          entry,
        } as RoomPreview,
        [ada],
        'me',
        true,
      )
    expect(reply('answered', 'Sure').text).toBe('Sure')
    expect(reply('failed', 'partial').text).toBe("Couldn't answer")
  })

  it('says a reply that is only a file sent one', () => {
    const last = {
      kind: 'reply',
      familiar: ada.id,
      outcome: 'answered',
      text: '',
      files: 1,
      at,
      entry,
    } as RoomPreview
    expect(previewOf(last, [ada], 'me', true)).toEqual({
      files: 1,
      text: 'Sent a file',
    })
    expect(previewOf(last, [ada], 'me').text).toBe('Ada sent a file')
  })

  it('says a failed reply failed, whatever it said', () => {
    expect(
      previewOf(
        {
          kind: 'reply',
          familiar: 9,
          name: 'Gone',
          outcome: 'failed',
          text: 'partial',
          at,
          entry,
        } as RoomPreview,
        [ada],
        'me',
      ).text,
    ).toBe("Gone couldn't answer")
  })
})

describe('latestFirst', () => {
  it('puts the newest first and keeps the rest in their order', () => {
    const rooms = [
      { id: 1 },
      { id: 2, last: { at: 10 } },
      { id: 3 },
      { id: 4, last: { at: 20 } },
    ] as { id: number; last?: RoomPreview }[]
    expect(latestFirst(rooms, (room) => room.last).map(({ id }) => id)).toEqual(
      [4, 2, 1, 3],
    )
  })
})

describe('plainText', () => {
  it('shows markdown as its words', () => {
    expect(
      plainText(
        '## A quick tour This shows **Markdown**, `code` and a [link](https://example.com). ### Lists - Groceries',
      ),
    ).toBe(
      'A quick tour This shows Markdown, code and a link. Lists - Groceries',
    )
  })

  it('leaves snake_case and lone stars alone, and drops a leading list marker', () => {
    expect(plainText('- use fetch_page * 2')).toBe('use fetch_page * 2')
  })
})
