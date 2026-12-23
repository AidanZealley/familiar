import { useQuery } from '@tanstack/react-query'
import { CopyText } from '@/components/copy-text'
import { PixelAvatar } from '@/components/pixel-avatar'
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
import { FieldError } from '@/components/ui/field'
import { restoreEffectQuery, titleOf } from '@/lib/snapshots'
import { useFamiliars } from '@/lib/workspace'
import type { RestoreDialogProps } from './types'

/**
 * Says what restoring a snapshot loses, and asks. Only the service can
 * stop itself to restore, so anywhere else it gives the command instead.
 */
export const RestoreDialog = ({
  snapshot,
  service,
  open,
  onClose,
  onRestore,
}: RestoreDialogProps) => {
  const familiars = useFamiliars()
  const effect = useQuery({
    ...restoreEffectQuery(snapshot.name),
    enabled: open,
  })
  // Only what's just been checked: Familiars may have changed since last time.
  const checked = effect.isFetching || effect.isError ? undefined : effect.data
  const { fromAnother, removed } = checked ?? {}

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* Many Familiars, or large text, can outgrow a phone. */}
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>Restore {titleOf(snapshot)}?</AlertDialogTitle>
          <AlertDialogDescription>
            {fromAnother
              ? "Another installation made this snapshot. It replaces everything here: Familiars, chats, memory, schedules, settings, logins and plugins. Stop Familiar there first, or both will send your reminders. Its Familiars' computers start empty here."
              : 'Everything since then is replaced: chats, memory, schedules, settings, logins and plugins. A computer given to a Familiar since then is deleted for good.'}{' '}
            Familiar saves how things are now as a snapshot first, then
            restarts.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {checked && !fromAnother && !removed && (
          <p className="text-xs text-destructive">
            Couldn't compare the Familiars. Any added since are removed, and
            their computers are deleted for good.
          </p>
        )}
        {!fromAnother && !!removed?.length && (
          <ul className="flex flex-col gap-2 border border-destructive/40 bg-destructive/5 p-3 text-xs">
            {removed.map((familiar) => (
              <li key={familiar.id} className="flex items-center gap-2.5">
                <PixelAvatar
                  familiar={
                    familiars.find(({ id }) => id === familiar.id) ?? familiar
                  }
                />
                <span>
                  <span className="font-medium">{familiar.name}</span> was added
                  since, so is removed. Its computer, if it has one, is deleted
                  for good.
                </span>
              </li>
            ))}
          </ul>
        )}
        {!service && (
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            Familiar isn't running as a service, so it can't restore itself.
            Stop it, then run this where it runs:
            <CopyText
              label="command"
              text={`familiar restore ${snapshot.name}`}
            />
          </div>
        )}
        <FieldError>{effect.error?.message}</FieldError>
        <AlertDialogFooter>
          <AlertDialogCancel>{service ? 'Cancel' : 'Close'}</AlertDialogCancel>
          {service && (
            <AlertDialogAction
              variant="destructive"
              // Not before it has said what's lost.
              disabled={!checked}
              onClick={() => checked && onRestore(checked)}
            >
              Restore
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
