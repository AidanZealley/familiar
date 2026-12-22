import { TrashIcon } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LoadingButton } from '@/components/loading-button'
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
import { Button } from '@/components/ui/button'
import { forgetMailbox, mailboxQuery } from '@/lib/email'
import type { SavedMailboxProps } from './types'

/** The mailbox a Familiar reads, to change or forget. */
export const SavedMailbox = ({
  familiar,
  mailbox,
  onChange,
}: SavedMailboxProps) => {
  const queryClient = useQueryClient()
  const forget = useMutation({
    mutationFn: () => forgetMailbox(familiar.id),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: mailboxQuery(familiar.id).queryKey,
      }),
  })

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border p-3">
        <div className="min-w-0">
          <div className="font-medium break-all">{mailbox.address}</div>
          <div className="break-all text-muted-foreground">
            {mailbox.server}
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onChange}>
            Change
          </Button>
          <AlertDialog onOpenChange={() => forget.reset()}>
            <AlertDialogTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="destructive"
                  aria-label={`Forget ${mailbox.address}`}
                />
              }
            >
              <TrashIcon />
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Forget {mailbox.address}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {familiar.name} can't read it any more. The mailbox and its
                  emails stay as they are.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {forget.error && (
                <p role="alert" className="text-sm text-destructive">
                  {forget.error.message}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={forget.isPending}>
                  Cancel
                </AlertDialogCancel>
                <LoadingButton
                  variant="destructive"
                  isLoading={forget.isPending}
                  onClick={() => forget.mutate()}
                >
                  Forget mailbox
                </LoadingButton>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
      <p className="text-muted-foreground">
        {familiar.name} reads it when it needs to, and never changes it. To turn
        email off and keep these details, use Tools.
      </p>
    </div>
  )
}
