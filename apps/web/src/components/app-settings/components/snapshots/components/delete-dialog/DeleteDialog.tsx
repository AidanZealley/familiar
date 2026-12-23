import { useMutation } from '@tanstack/react-query'
import { LoadingButton } from '@/components/loading-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { FieldError } from '@/components/ui/field'
import { queryClient } from '@/lib/familiar'
import { deleteSnapshot, snapshotsQuery, titleOf } from '@/lib/snapshots'
import type { DeleteDialogProps } from './types'

/** Asks before deleting a snapshot, as it can't be undone. */
export const DeleteDialog = ({
  snapshot,
  open,
  onClose,
}: DeleteDialogProps) => {
  const remove = useMutation({
    mutationFn: () => deleteSnapshot(snapshot.name),
    onSuccess: async () => {
      await queryClient.invalidateQueries(snapshotsQuery)
      onClose()
    },
  })
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !next && !remove.isPending && onClose()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this snapshot?</AlertDialogTitle>
          <AlertDialogDescription>
            {titleOf(snapshot)}. You won't be able to go back to it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FieldError>{remove.error?.message}</FieldError>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <LoadingButton
            variant="destructive"
            isLoading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Delete
          </LoadingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
