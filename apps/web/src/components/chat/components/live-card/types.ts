import type { CardDetails } from '@/cards/catalog'

export type LiveCardProps = CardDetails & {
  /** Whose card it is: it reads and runs that Familiar's tools. */
  familiar: number
  /** The call that showed it, recorded with each run from it. */
  call: string
}
