import type { ReactNode } from 'react'

export type PageKeyProps = {
  label: string
  onClick: () => void
  className?: string
  children: ReactNode
}
