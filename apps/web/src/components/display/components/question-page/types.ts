import type { Question } from '@familiar-ai/client'
import type { Character } from '../../types'

export type QuestionPageProps = {
  character: Character
  /** Keyed by its ID, as each is answered once. */
  question: Question
  onHome: () => void
}
