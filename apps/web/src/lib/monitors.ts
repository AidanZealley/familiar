import { queryOptions } from '@tanstack/react-query'
import { workspace } from './familiar'

/** A Familiar's monitors. Removing one is a mutation keyed the same way. */
export const monitorsKey = (familiar: number) => ['monitors', familiar] as const

export const monitorsQuery = (familiar: number) =>
  queryOptions({
    queryKey: monitorsKey(familiar),
    queryFn: () => workspace.monitors.list(familiar),
  })
