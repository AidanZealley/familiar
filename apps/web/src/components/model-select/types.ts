import type { ModelOption, ModelRef } from '@familiar-ai/client'

export type ModelSelectProps = {
  /** What it may be set to. */
  options: Pick<ModelOption, 'model' | 'name'>[]
  /** The one chosen; `null` follows `fallback`, or is `none`. */
  value: ModelRef | null
  /** What it runs on unless one is chosen; offered as "Default". */
  fallback?: ModelRef
  /** Without a `fallback`, offers `null` as this, such as "None". */
  none?: string
  /** The model picked, or `null` for the default or none. */
  onChange: (model: ModelRef | null) => void
  disabled?: boolean
}
