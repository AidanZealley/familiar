import type { Icon } from '@phosphor-icons/react'

export type RequestFilterProps = {
  /** What it filters by: `Familiar`. */
  label: string
  icon: Icon
  /** What `all` reads as: `All Familiars`. */
  all: string
  options: { value: string; label: string }[]
  /** The chosen option, or `all`. */
  value: string
  onChange: (value: string) => void
}
