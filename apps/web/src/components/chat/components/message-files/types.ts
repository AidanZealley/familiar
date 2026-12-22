import type { FileRef } from '@familiar-ai/client'

export type MessageFilesProps = {
  files: readonly FileRef[]
  /** The side its message is on: a person's at the end. */
  align?: 'start' | 'end'
}
