import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { roomStreams, workspace } from '@/lib/familiar'
import { useStream } from '@/lib/streams'

const never = () => () => {}

/**
 * The person's chat with a Familiar, and what's in it once that's loaded. Made
 * on first visit, as opening it in the app does.
 */
export const useChat = (familiar: number | undefined) => {
  const { data: dm } = useQuery({
    queryKey: ['dm', familiar],
    queryFn: () => workspace.familiars.dm(familiar!),
    enabled: familiar !== undefined,
    staleTime: Infinity,
  })
  const room = useStream(roomStreams, dm)
  const transcript = useSyncExternalStore(
    room?.subscribe ?? never,
    () => room?.getState().transcript,
  )
  const jobs = useSyncExternalStore(
    room?.subscribe ?? never,
    () => room?.getState().jobs,
  )
  return { room, transcript, jobs }
}
