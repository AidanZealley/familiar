import { useState, useTransition } from 'react'
import { useRoomStore } from '@familiar-ai/client/react'
import { LoadingButton } from '@/components/loading-button'
import type { TranscriptGapProps } from './types'

export const TranscriptGap = ({ gap }: TranscriptGapProps) => {
  const room = useRoomStore()
  const [loading, startLoading] = useTransition()
  const [failed, setFailed] = useState(false)
  const load = () =>
    startLoading(async () => {
      try {
        await room.loadGap(gap)
        setFailed(false)
      } catch {
        setFailed(true)
      }
    })
  return (
    <div className="flex justify-center">
      <LoadingButton
        variant="secondary"
        size="sm"
        isLoading={loading}
        onClick={load}
      >
        {failed ? "Couldn't load messages. Retry" : 'Load missing messages'}
      </LoadingButton>
    </div>
  )
}
