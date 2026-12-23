import { HourglassSpinner } from '@/components/hourglass-spinner'

/** A running restore, through Familiar stopping and starting again. */
export const RestoreProgress = () => (
  <div role="status" className="flex flex-col gap-2 border p-3">
    <span className="flex items-center gap-2 text-sm font-medium">
      <HourglassSpinner />
      Restoring
    </span>
    <span className="text-xs text-muted-foreground">
      Familiar stops while its data is replaced, and this page reloads once it's
      back. You can close it; the restore carries on.
    </span>
  </div>
)
