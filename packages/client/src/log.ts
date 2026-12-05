import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { applyImmutable } from '@earendil-works/chord/delta'
import {
  ConversationTranscript,
  type ConversationView,
  type TranscriptView,
} from '@earendil-works/pi-durable'
import type { RoomActivity, StreamEvent } from '@familiar-ai/core/http'
import type { StoreApi } from 'zustand/vanilla'
import type { FetchHistory } from './commands.ts'
import {
  assistantText,
  toRoomTranscript,
  type Transcript,
  type TranscriptGap,
} from './transcript.ts'

/** The room store's log fields, which this module owns. */
export type LogState = {
  /** The room log's view: Pi's window of its newest entries. */
  view: ConversationView | undefined
  /** The room's turns in progress, live. */
  turns: RoomActivity | null | undefined
  /** Every entry loaded and the live activity; unchanged by unrelated updates. */
  transcript: Transcript | undefined
}

/**
 * Pi's ConversationTranscript holds every entry the room has shown or
 * loaded, the gaps between and whether earlier entries exist; the log adds
 * the room's turns. Loads reject on failure, so whoever shows a load shows
 * its progress and failure.
 */
export const createLog = (
  set: StoreApi<LogState>['setState'],
  get: StoreApi<LogState>['getState'],
  history: FetchHistory,
) => {
  const transcript = new ConversationTranscript(history)
  // Pi's newest view of the transcript, the same object while nothing changes.
  let merged: TranscriptView | undefined
  // Pi clears its generation when the tools start. Keep the first round's
  // text visible until the room posts the finished reply.
  let acknowledgments = new Map<
    number,
    { cause: RoomActivity[string]['cause']; text: string }
  >()

  /** The transcript for `view` and `turns`, derived only when either changes. */
  const show = (view: TranscriptView | undefined, turns = get().turns) => {
    const unchanged = view === merged && turns === get().turns
    merged = view
    return {
      turns,
      transcript: unchanged
        ? get().transcript
        : view &&
          toRoomTranscript(
            view,
            turns ?? {},
            (familiar) => acknowledgments.get(familiar)?.text,
          ),
    }
  }

  const receive = (view: ConversationView | undefined) => ({
    view,
    ...show(view && transcript.merge(view)),
  })

  const updateTurns = (turns: LogState['turns']) => {
    const previous = acknowledgments
    acknowledgments = new Map()
    for (const turn of Object.values(turns ?? {})) {
      if (turn.status !== 'running') {
        continue
      }
      const prior = previous.get(turn.familiar)
      const text =
        turn.round === 0
          ? assistantText(turn.generation?.message)
          : prior?.cause === turn.cause
            ? prior?.text
            : undefined
      if (text) {
        acknowledgments.set(turn.familiar, { cause: turn.cause, text })
      }
    }
    return show(merged, turns)
  }

  return {
    receive,
    apply: (ops: Extract<StreamEvent, { event: 'ops' }>['data']) =>
      receive(applyImmutable(get().view, ops)),
    turns: updateTurns,
    /** Where a new watch continues the transcript: Pi's `resume` window. */
    resume: () => transcript.resume,
    // Pi shares concurrent loads of the same page, so callers needn't guard.
    // A load's own result can be older than a view merged as it settled, so
    // the transcript comes from merging the newest view again.
    loadOlder: async () => {
      await transcript.loadEarlier(BACKGROUND_CONTEXT)
      set(receive(get().view))
    },
    loadGap: async (gap: TranscriptGap) => {
      await transcript.fillGap(gap, BACKGROUND_CONTEXT)
      set(receive(get().view))
    },
  }
}
