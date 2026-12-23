import type { Talk } from '../../talk'

export type TalkKeyProps = {
  talk?: Talk
  /** It's in the column beside a card or computer. */
  narrow?: boolean
  className?: string
}
