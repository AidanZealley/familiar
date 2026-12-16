import type { Tx } from '@earendil-works/pi-durable'
import type { Author } from '../../conversation/message.ts'
import type { RoomId } from '../../rooms/rooms.ts'
import type { FamiliarId } from '../../workspace/familiars.ts'

/**
 * Filing's one optional output beyond notes and the journal: something a
 * person clearly cares about the ongoing state of, which the Familiar might
 * watch. Memory only proposes it, with evidence like a note's; whoever
 * gives filing a `FilingWatch` (monitors) decides what becomes of it.
 */
export type WatchCandidate = {
  /** What to keep an eye on, in filing's words. */
  about: string
  /** The person's words it rests on, found in the batch. */
  quote: string
  /** Who said them: who it would be for. */
  author: Author
  /** Where they said them. */
  room: RoomId
}

export type FilingWatch = {
  /**
   * What filing is told of what `familiar` can watch through, watches and
   * stopped, or undefined when it can watch nothing: then it's asked for
   * no candidate.
   */
  summary(tx: Tx, familiar: FamiliarId): Promise<string | undefined>
  /** Takes the call's candidate, in the commit that files its batch. */
  candidate(
    tx: Tx,
    familiar: FamiliarId,
    candidate: WatchCandidate,
  ): Promise<void>
}
