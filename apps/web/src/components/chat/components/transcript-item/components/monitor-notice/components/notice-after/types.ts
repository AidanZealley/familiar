import type { NoticeAfter } from '../../types'

export type NoticeAfterProps = {
  after: Exclude<NoticeAfter, { outcome: 'ask' }>
  /**
   * Undoes a step down; offered only after one, while the monitor is still
   * at the level it set, so it never brings back an older level.
   */
  canUndo: boolean
  onUndo(): void
  undoing: boolean
}
