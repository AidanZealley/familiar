import type { ContextUse } from '@familiar-ai/client'

export type ContextScale = 'limit' | 'window'

export type ContextBarProps = {
  use: ContextUse
  /** What the bar's full width is: the compaction limit, or the model's window. */
  scale: ContextScale
}
