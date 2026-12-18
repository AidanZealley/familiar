import { useMutation } from '@tanstack/react-query'
import { TrashIcon } from '@phosphor-icons/react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import { workspace } from '@/lib/familiar'
import type { RemoveWebhookProps } from './types'

export const RemoveWebhook = ({
  webhook: { id, name, monitors },
}: RemoveWebhookProps) => {
  const remove = useMutation({
    mutationKey: ['webhooks'],
    // Once it's gone from the list, Webhooks shows the list again.
    mutationFn: () => workspace.webhooks.remove(id),
  })

  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="destructive" />}>
        <TrashIcon />
        Remove
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its URL stops working
            {monitors > 0 &&
              `, and ${monitors === 1 ? 'the monitor' : `the ${monitors} monitors`} watching it ${monitors === 1 ? 'ends' : 'end'}`}
            .
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.error && (
          <p className="text-sm text-destructive">{remove.error.message}</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <LoadingButton
            variant="destructive"
            isLoading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Remove
          </LoadingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
