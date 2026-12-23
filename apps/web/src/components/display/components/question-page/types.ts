import type { Question } from '@familiar-ai/client'
import type { Character } from '../../types'

export type QuestionPageProps = {
  character: Character
  /** Keyed by its ID, as each is answered once. */
  question: Question
  /** The background job it's for, by its title, if it isn't for the chat. */
  job?: string
  onHome: () => void
}
