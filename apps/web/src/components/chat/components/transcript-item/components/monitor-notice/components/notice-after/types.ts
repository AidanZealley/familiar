import type { NoticeAfter } from '../../types'

export type NoticeAfterProps = {
  after: Exclude<NoticeAfter, { kind: 'asking' }>
  /** Undoes a step down; only offered after one. */
  onUndo(): void
  undoing: boolean
}
