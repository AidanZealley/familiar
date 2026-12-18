import type { TranscriptItem } from '@familiar-ai/client'

export type MonitorWatchingProps = {
  watching: Extract<TranscriptItem, { type: 'watching' }>
  className?: string
}
