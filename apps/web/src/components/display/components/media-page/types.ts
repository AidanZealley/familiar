import type { Media } from '@/lib/latest-message'
import type { Character, Mood } from '../../types'

export type MediaPageProps = {
  character: Character
  mood: Mood
  /** As Markdown. */
  text: string
  media: Media
  onRead: () => void
  onHome: () => void
}
