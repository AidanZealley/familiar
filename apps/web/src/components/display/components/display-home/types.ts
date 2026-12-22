import type { Character } from '../../types'

export type DisplayHomeProps = {
  characters: readonly Character[]
  onPick: (familiar: number) => void
}
