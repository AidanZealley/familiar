import type { ReactNode } from 'react'

export type PageKeyProps = {
  label: string
  onClick: () => void
  disabled?: boolean
  className?: string
  children: ReactNode
}
