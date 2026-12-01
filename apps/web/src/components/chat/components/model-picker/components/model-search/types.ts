import type { ModelOption } from '@familiar-ai/client'
import type { ReactNode, RefObject } from 'react'

export type ModelGroup = { provider: string; items: ModelOption[] }

export type ModelSearchProps = {
  /** The models to search, flat or by provider. */
  items: ModelOption[] | ModelGroup[]
  /** The model in use. */
  value: ModelOption
  onChange: (option: ModelOption) => void
  query: string
  onQueryChange: (query: string) => void
  /** The search box, for what holds it to focus. */
  inputRef?: RefObject<HTMLInputElement | null>
  /** The list of matches, as a `ComboboxList`. */
  children: ReactNode
}
