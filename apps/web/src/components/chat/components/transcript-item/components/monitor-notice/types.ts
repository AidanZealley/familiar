import type { Proactivity, TranscriptItem } from '@familiar-ai/client'

export type MonitorNoticeProps = {
  notice: Extract<TranscriptItem, { type: 'notice' }>
}

/**
 * What the person did to the monitor from this card, if anything: asked
 * at quiet whether to stop, stepped it down (with the level it was, for
 * undo), kept it quiet, or stopped it.
 */
export type NoticeAfter =
  | { kind: 'asking' }
  | { kind: 'quieter'; was: Proactivity }
  | { kind: 'kept' }
  | { kind: 'stopped' }
