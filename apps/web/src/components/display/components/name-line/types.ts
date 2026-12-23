import type { Mood } from '../../types'

export type NameLineProps = {
  name: string
  mood: Mood
  /** Something to say for a moment, instead of what it's doing. */
  note?: string
  className?: string
}
