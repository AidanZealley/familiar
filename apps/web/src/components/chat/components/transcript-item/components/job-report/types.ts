import type { TranscriptItem } from '@familiar-ai/client'

export type JobReportProps = {
  report: Extract<TranscriptItem, { type: 'job' }>
}
