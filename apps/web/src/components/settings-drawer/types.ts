import type { ReactNode } from 'react'

export type SettingsDrawerProps = {
  open: boolean
  onClose(): void
  title: string
  description: string
  /** A form, ending in a DrawerFooter. */
  children: ReactNode
}
