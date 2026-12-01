import type { ModelOption } from '@familiar-ai/client'
import type { RefObject } from 'react'

export type ModelListProps = {
  options: ModelOption[]
  /** The model in use, whose provider shows first. */
  value: ModelOption
  onChange: (option: ModelOption) => void
  /** The search box, for the popover to focus. */
  search: RefObject<HTMLInputElement | null>
}
