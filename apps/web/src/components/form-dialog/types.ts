import type { ReactNode } from 'react'

export type FormDialogProps = {
  open: boolean
  title: string
  description: ReactNode
  canSubmit: boolean
  onSubmit: () => void
  onClose: () => void
  /** It has finished closing, so its fields can be cleared unseen. */
  onClosed: () => void
  /** The form's fields. */
  children: ReactNode
}
