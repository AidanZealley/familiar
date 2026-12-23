import { useState } from 'react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { useNow } from '@/lib/now'

/** When to say what to do if Familiar isn't coming back. */
const LONG_MS = 2 * 60 * 1000

/** A running restore, through Familiar stopping and starting again. */
export const RestoreProgress = () => {
  const now = useNow(5000)
  const [since] = useState(now)
  return (
    <div role="status" className="flex flex-col gap-2 border p-3">
      <span className="flex items-center gap-2 text-sm font-medium">
        <HourglassSpinner />
        Restoring
      </span>
      <span className="text-xs text-muted-foreground">
        Familiar stops while its data is replaced, and this page reloads once
        it's back. You can close it; the restore carries on.
      </span>
      {now - since > LONG_MS && (
        <span className="text-xs">
          This is taking a while. If it doesn't finish, run familiar status on
          the machine Familiar runs on: it says whether it's running, and its
          address, which the snapshot may have changed. familiar logs says what
          went wrong.
        </span>
      )}
    </div>
  )
}
