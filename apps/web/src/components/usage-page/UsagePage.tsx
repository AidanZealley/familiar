import { CaretLeftIcon, InfoIcon } from '@phosphor-icons/react'
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { PaneLoader } from '@/components/pane-loader'
import { Problem } from '@/components/problem'
import { Button } from '@/components/ui/button'
import { workspace } from '@/lib/familiar'
import { breakdown, KIND_LABELS } from '@/lib/usage'
import { usageRequestsQuery } from '@/lib/usage-queries'
import { nameOf, useFamiliars } from '@/lib/workspace'
import { CostChart } from './components/cost-chart'
import { RequestsTable } from './components/requests-table'
import { SpendBars } from './components/spend-bars'
import { UsageTiles } from './components/usage-tiles'
import { WindowPicker } from './components/window-picker'
import type { UsageWindow } from './components/window-picker/types'

/**
 * What the Familiars' model calls cost: a window's spend by day and model,
 * by Familiar and by kind, and every request. It shows once the summary and
 * the first page of requests are both in, so nothing pops in after; the
 * window's numbers keep showing while the next window loads.
 */
export const UsagePage = () => {
  const familiars = useFamiliars()
  const [days, setDays] = useState<UsageWindow>(7)
  const summary = useQuery({
    queryKey: ['usage', 'summary', days],
    queryFn: () => workspace.usage.summary(days),
    placeholderData: keepPreviousData,
  })
  const requests = useInfiniteQuery(usageRequestsQuery)
  const bars = useMemo(() => {
    if (!summary.data) {
      return undefined
    }
    return {
      familiars: breakdown(summary.data, 'familiar').map((share) => ({
        ...share,
        label: nameOf(familiars, Number(share.key)),
      })),
      kinds: breakdown(summary.data, 'kind').map((share) => ({
        ...share,
        label: KIND_LABELS[share.key as keyof typeof KIND_LABELS],
      })),
    }
  }, [summary.data, familiars])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-(--chrome) shrink-0 items-center gap-1 border-b border-border/60 px-2 pt-(--status-bar) md:px-4">
        <Button
          variant="ghost"
          size="icon-lg"
          className="md:hidden"
          aria-label="All conversations"
          nativeButton={false}
          render={<Link to="/" />}
        >
          <CaretLeftIcon />
        </Button>
        <h2 className="flex-1 pl-1 font-heading text-sm font-medium">Usage</h2>
        <WindowPicker value={days} onChange={setDays} />
      </header>

      {summary.isPending || requests.isPending ? (
        <PaneLoader />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
            {summary.isError || !summary.data || !bars ? (
              <Problem
                title="Couldn't load usage"
                description="Try again in a moment."
                action={
                  <Button onClick={() => summary.refetch()}>Try again</Button>
                }
                details={summary.error?.message}
              />
            ) : (
              <>
                <UsageTiles summary={summary.data} />
                <CostChart summary={summary.data} />
                <div className="grid gap-4 md:grid-cols-2">
                  <SpendBars title="By Familiar" bars={bars.familiars} />
                  <SpendBars title="By kind" bars={bars.kinds} />
                </div>
              </>
            )}
            <RequestsTable />
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <InfoIcon className="mt-px shrink-0" />
              Costs are catalogue prices. On a subscription login they show what
              the API would charge, not your bill.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
