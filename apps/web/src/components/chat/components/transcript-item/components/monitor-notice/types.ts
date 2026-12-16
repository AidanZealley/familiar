import type { TranscriptItem } from '@familiar-ai/client'

export type MonitorNoticeProps = {
  notice: Extract<TranscriptItem, { type: 'notice' }>
}
