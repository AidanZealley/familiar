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
import type { RemoveServerProps } from './types'

export const RemoveServer = ({ connection }: RemoveServerProps) => {
  const { name, transport } = connection
  const count = useMutation({
    mutationFn: () => workspace.mcp.monitorCount(name),
  })
  const remove = useMutation({
    mutationKey: ['connections'],
    // Once it's gone from the list, Connections shows the list again.
    mutationFn: () => workspace.mcp.remove(name),
  })

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open) {
          count.mutate()
        } else {
          count.reset()
        }
      }}
    >
      <AlertDialogTrigger render={<Button variant="destructive" />}>
        <TrashIcon />
        Remove
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Familiar stops using its tools now
            {transport.type === 'stdio'
              ? ' and its process stops'
              : transport.auth.type === 'bearer' &&
                ', and its token is deleted'}
            . To use it again, add it again.
            {count.data
              ? ` This also removes ${count.data} ${count.data === 1 ? 'monitor' : 'monitors'} across your Familiars.`
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {count.error && (
          <p role="alert">
            Couldn’t check which monitors use this connection. Reopen this
            dialog to try again.
          </p>
        )}
        {remove.error && (
          <p className="text-sm text-destructive">{remove.error.message}</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <LoadingButton
            variant="destructive"
            disabled={!count.isSuccess}
            isLoading={remove.isPending || count.isPending}
            onClick={() => remove.mutate()}
          >
            Remove
          </LoadingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
