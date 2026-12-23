import type { Character } from '../../types'

export type HomeColumnProps = {
  character: Character
  /** Its portrait's width and height. */
  size: number
  /** Smaller words, to fit everyone on a TV. */
  small?: boolean
  onPick?: () => void
}
