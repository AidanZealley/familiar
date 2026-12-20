import type { SeeLess, TranscriptItem } from '@familiar-ai/client'

export type MonitorNoticeProps = {
  notice: Extract<TranscriptItem, { type: 'notice' }>
}

export type NoticeAfter = SeeLess | { outcome: 'kept' } | { outcome: 'stopped' }
