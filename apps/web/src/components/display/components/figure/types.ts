import type { Character } from '../../types'

export type FigureProps = {
  character: Character
  /** Width and height: whole multiples of 32 keep a portrait's pixels whole. */
  size: number
  talking?: boolean
  /** In the middle of its page, rather than against the left edge. */
  centred?: boolean
}
