import type { ReactNode } from 'react'

export type ChoiceCardProps = {
  /** Its value in the surrounding `RadioGroup`. */
  value: string
  title: ReactNode
  /** Under the title, muted. */
  description?: ReactNode
  /**
   * Below the choice, such as what it needs once chosen: each child a
   * section, set apart by a rule.
   */
  children?: ReactNode
}
