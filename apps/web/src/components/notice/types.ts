import type { Icon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'

export type NoticeProps = {
  icon: Icon
  title: string
  description: string
  /** The button that deals with it. */
  action?: ReactNode
  className?: string
}
