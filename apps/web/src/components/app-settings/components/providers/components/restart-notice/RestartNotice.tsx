import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Notice } from '@/components/notice'
import { RestartDialog } from '@/components/restart-dialog'
import { Button } from '@/components/ui/button'
import { useWorkspace } from '@/lib/familiar'
import { modelProvider } from '@/lib/model-providers'
import { modelDefaultsQuery } from '@/lib/models'
import { awaitingRestart, providerKeysQuery } from '@/lib/providers'
import { updateQuery } from '@/lib/updates'

const names = new Intl.ListFormat('en', { type: 'conjunction' })

/**
 * Names the providers connected since Familiar started, whose models it
 * offers from its next start, and restarts it where the daemon can say
 * whether it can.
 */
export const RestartNotice = () => {
  const account = useWorkspace((state) => state.account)
  const { data: keys } = useQuery(providerKeysQuery)
  const { data: defaults } = useQuery(modelDefaultsQuery)
  const { data: update } = useQuery(updateQuery)
  const [open, setOpen] = useState(false)
  const waiting = awaitingRestart(account, keys, defaults?.options)

  if (!waiting.length) {
    return null
  }
  const named = names.format(waiting.map((id) => modelProvider(id).name))
  return (
    <Notice
      icon={ArrowClockwiseIcon}
      title={`Restart to use ${named}`}
      description={`${waiting.length === 1 ? 'Its' : 'Their'} models are offered from Familiar’s next start.`}
      action={
        update && (
          <RestartDialog
            open={open}
            onOpenChange={setOpen}
            info={update}
            description={`It stops for a moment, then offers models from ${named}.`}
            trigger={<Button>Restart</Button>}
          />
        )
      }
    />
  )
}
