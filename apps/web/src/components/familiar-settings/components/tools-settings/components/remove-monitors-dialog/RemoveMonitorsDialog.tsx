import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { RemoveMonitorsDialogProps } from './types'

export const RemoveMonitorsDialog = ({
  source,
  familiar,
  count,
  open,
  onOpenChange,
  onConfirm,
}: RemoveMonitorsDialogProps) => (
  <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          Switch off {source} for {familiar}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          This will permanently remove {count}{' '}
          {count === 1 ? 'monitor' : 'monitors'}. Switching {source} back on
          won’t restore {count === 1 ? 'it' : 'them'}.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          onClick={() => {
            onOpenChange(false)
            onConfirm()
          }}
        >
          Switch off and remove
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
)
