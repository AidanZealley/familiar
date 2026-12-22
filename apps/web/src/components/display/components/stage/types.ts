import type { ReactNode } from 'react'

export type StageProps = {
  /** It has lost Familiar, so what's shown may be out of date. */
  lost: boolean
  children: ReactNode
}
