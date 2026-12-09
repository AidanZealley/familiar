import type { ReactNode } from 'react'

export type StatTileProps = {
  label: string
  value: string
  /** One or two quiet lines under the value. */
  children?: ReactNode
}
