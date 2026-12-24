import { useMutation } from '@tanstack/react-query'
import { BoxArrowUpIcon } from '@phosphor-icons/react'
import { toast } from '@/components/ui/toast'
import { LoadingButton } from '@/components/loading-button'
import { workspace } from '@/lib/familiar'
import { RoomRow } from '../../../room-row'
import type { ArchivedRoomRowProps } from './types'

/**
 * An archived room's row, with Unarchive beside it rather than inside its
 * link: shown on hover with a pointer, always on touch.
 */
export const ArchivedRoomRow = ({ room }: ArchivedRoomRowProps) => {
  const unarchive = useMutation({
    mutationFn: () => workspace.rooms.unarchive(room.id),
    onError: (error) =>
      toast.add({
        type: 'error',
        title: `Couldn't unarchive ${room.name}. ${error.message}`,
      }),
  })

  return (
    <div className="group/archived-row relative">
      <RoomRow room={room} className="pr-10" />
      <LoadingButton
        variant="ghost"
        size="icon-sm"
        aria-label={`Unarchive ${room.name}`}
        title="Unarchive"
        isLoading={unarchive.isPending}
        onClick={() => unarchive.mutate()}
        className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground pointer-fine:opacity-0 pointer-fine:group-hover/archived-row:opacity-100 pointer-fine:focus-visible:opacity-100"
      >
        <BoxArrowUpIcon />
      </LoadingButton>
    </div>
  )
}
