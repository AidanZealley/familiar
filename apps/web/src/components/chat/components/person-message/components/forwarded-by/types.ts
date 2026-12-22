import type { TranscriptItem } from '@familiar-ai/client'

export type ForwardedByProps = {
  by: NonNullable<Extract<TranscriptItem, { type: 'message' }>['forwardedBy']>
}
