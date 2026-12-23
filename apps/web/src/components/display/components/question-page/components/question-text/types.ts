import type { Question } from '@familiar-ai/client'

export type QuestionTextProps = {
  question: Question
  /** The background job it's for, by its title. */
  job?: string
}
