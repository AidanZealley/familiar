import type { LatestMessage } from '@/lib/latest-message'
import type { Talk } from '../../talk'
import type { Character, Mood } from '../../types'

export type MessagePageProps = {
  character: Character
  mood: Mood
  /** Undefined until its chat has loaded. */
  message?: Pick<LatestMessage, 'after' | 'text' | 'live'>
  /** What's behind it, to go back to: `Card`. */
  waiting?: string
  onReturn: () => void
  /** Undefined where nothing can listen. */
  talk?: Talk
  onHome: () => void
}
