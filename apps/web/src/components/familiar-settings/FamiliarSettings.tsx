import { FamiliarContext, familiarStreams } from '@/lib/familiar'
import { useStream } from '@/lib/streams'
import { useFamiliarSummary } from '@/lib/workspace'
import { FamiliarDialog } from './components/familiar-dialog'
import type { FamiliarSettingsProps } from './types'

/** Everything about one Familiar, from its stream and the workspace's. */
export const FamiliarSettings = ({ id }: FamiliarSettingsProps) => {
  const familiar = useFamiliarSummary(id)
  const store = useStream(familiarStreams, familiar && id)

  return (
    familiar &&
    store && (
      <FamiliarContext value={store}>
        <FamiliarDialog familiar={familiar} />
      </FamiliarContext>
    )
  )
}
