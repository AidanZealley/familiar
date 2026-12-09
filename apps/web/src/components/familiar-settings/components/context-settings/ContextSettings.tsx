import type { ContextUse } from '@familiar-ai/client'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { LoadingLabel } from '@/components/loading-label'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useFamiliarStore } from '@/lib/familiar'
import { formatCompact } from '@/lib/format'
import { ContextBar } from './components/context-bar'
import type { ContextScale } from './components/context-bar/types'
import { ContextList } from './components/context-list'
import type { ContextSettingsProps } from './types'

/**
 * What the Familiar sends with each request and where its model compacts,
 * as it stands now: one bar scaled to the compaction limit (or the model's
 * whole window), with the numbers under it.
 */
export const ContextSettings = ({ familiar }: ContextSettingsProps) => {
  const store = useFamiliarStore()
  const [scale, setScale] = useState<ContextScale>('limit')
  const context = useQuery({
    queryKey: ['context', familiar.id],
    queryFn: () => store.context(),
  })

  if (context.isPending) {
    return <LoadingLabel label="Reading context…" />
  }
  if (context.isError) {
    return (
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        Couldn’t read {familiar.name}’s context.
        <Button variant="outline" size="sm" onClick={() => context.refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  const use = context.data
  const { limits, measured, model } = use

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        {model
          ? `${model.modelId} reads up to ${limits ? formatCompact(limits.contextWindow) : 'a window the catalogue doesn’t list'} tokens; ${familiar.name} compacts well before that.`
          : `${familiar.name} has no chat model set.`}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          {measured && (
            <>
              <b className="font-sans text-base font-medium tabular-nums">
                {formatCompact(measured.tokens)}
              </b>
              <span className="text-muted-foreground">
                {limits && ` of ${formatCompact(limits.limit)}`} ·{' '}
                {untilCompaction(use)}
              </span>
            </>
          )}
          {!measured && (
            <span className="text-muted-foreground">No request yet.</span>
          )}
        </p>
        {limits && (
          <Tabs
            value={scale}
            onValueChange={(next) => setScale(next as ContextScale)}
          >
            <TabsList aria-label="Scale">
              <TabsTrigger value="limit">To limit</TabsTrigger>
              <TabsTrigger value="window">Window</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </div>

      <ContextBar use={use} scale={scale} />
      <ContextList use={use} />

      <p className="text-xs text-muted-foreground">
        Parts are estimated from what the next request sends; the extras are the
        gap to the last request’s measured input.
        {limits &&
          ` Compaction starts in the background at ${formatCompact(limits.backgroundStart)}, keeps the latest ${formatCompact(limits.keepRecent)}, and a request over ${formatCompact(limits.limit)} waits for it.`}
      </p>
    </div>
  )
}

/** Where the last request stood against compaction, in words. */
const untilCompaction = ({ limits, measured }: ContextUse) => {
  if (!limits || !measured) {
    return 'no compaction limit known'
  }
  if (measured.tokens >= limits.limit) {
    return 'at the limit: the next request waits for compaction'
  }
  return measured.tokens >= limits.backgroundStart
    ? 'past where background compaction starts'
    : `${formatCompact(limits.backgroundStart - measured.tokens)} until background compaction starts`
}
