import type { ReactNode } from 'react'

export type AttachedCountProps = {
  icon: ReactNode
  count: number
  /** What's counted, as `image`. */
  noun: string
}
