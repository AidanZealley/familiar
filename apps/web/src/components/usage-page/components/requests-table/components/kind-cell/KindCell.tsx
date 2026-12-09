import { Link } from '@tanstack/react-router'
import { KIND_LABELS } from '@/lib/usage'
import { titleOf, useFamiliars, useRoomSummary } from '@/lib/workspace'
import type { KindCellProps } from './types'

/**
 * What the call was for. A chat call's reply is in a room, so that names
 * the room and opens it; a reminder delivered straight to the chat has
 * none, nor does a call for memory or a decision.
 */
export const KindCell = ({ request }: KindCellProps) => {
  const familiars = useFamiliars()
  const room = useRoomSummary(request.room ?? -1)
  const label = KIND_LABELS[request.kind]

  if (request.room === undefined || !room) {
    return <>{label}</>
  }
  const where = room.kind === 'dm' ? 'DM' : titleOf(room, familiars)
  return (
    <>
      {label}{' '}
      <Link
        to="/room/$room"
        params={{ room: String(request.room) }}
        aria-label={`Open the reply in ${where}`}
        className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        in {where}
      </Link>
    </>
  )
}
