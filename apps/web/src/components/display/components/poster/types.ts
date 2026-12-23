import type { DisplayView } from '@/lib/display-types'
import type { Character } from '../../types'

export type PosterProps = {
  character: Character
  /** What the daemon last said to show. */
  view: Extract<DisplayView, { kind: 'familiar' }>
  /** Goes up each time the daemon says so, even the same again. */
  shown: number
  /** The display's ID. */
  display: string
  /** Something in its room can listen. */
  canTalk: boolean
  onHome: () => void
}
