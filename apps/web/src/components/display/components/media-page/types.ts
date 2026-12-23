import type { Character, Mood, Shown } from '../../types'

export type MediaPageProps = {
  character: Character
  mood: Mood
  /** As Markdown. */
  text: string
  media: Shown
  onRead: () => void
  onHome: () => void
}
