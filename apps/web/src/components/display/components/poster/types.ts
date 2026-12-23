import type { DisplayView } from '@/lib/display-types'
import type { Character } from '../../types'

export type PosterProps = {
  character: Character
  /** What the daemon last said to show, a new object each time it says so. */
  view: Extract<DisplayView, { kind: 'familiar' }>
  /** Its ID. */
  display: string
  /** Something in its room can listen. */
  canTalk: boolean
  onHome: () => void
}
