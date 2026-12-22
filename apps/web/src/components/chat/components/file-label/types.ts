import type { ReactNode } from 'react'

export type FileLabelProps = {
  name: string
  /** In bytes. */
  size: number
  /** The host no longer keeps it. */
  gone?: boolean
  /** What can be done with it, such as a download button. */
  action?: ReactNode
}
