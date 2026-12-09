import { WarningIcon } from '@phosphor-icons/react'
import {
  formatCompact,
  formatDayAt,
  formatPercent,
  formatTime,
  formatUsd,
} from '@/lib/format'
import { worstCacheBin } from '@/lib/usage'
import { StatTile } from './components/stat-tile'
import type { UsageTilesProps } from './types'

/** The window's spend, how well its prompts cached, what a request cost, and the lifetime total. */
export const UsageTiles = ({ summary }: UsageTilesProps) => {
  const { days, totals, lifetime } = summary
  const worst = worstCacheBin(summary)
  const sent = totals.input + totals.cacheRead + totals.cacheWrite

  return (
    <div className="grid grid-cols-2 gap-px border bg-border md:grid-cols-4">
      <StatTile
        label={
          days === 1 ? 'Spend · last 24 hours' : `Spend · last ${days} days`
        }
        value={formatUsd(totals.cost)}
      >
        <span>{totals.requests.toLocaleString()} requests</span>
      </StatTile>
      <StatTile
        label="Cache hit"
        value={
          totals.cacheHitRate === null
            ? '—'
            : formatPercent(totals.cacheHitRate)
        }
      >
        {worst ? (
          <span
            className={
              worst.cacheHit < 0.5
                ? 'flex items-center gap-1 text-amber-600 dark:text-amber-400'
                : undefined
            }
          >
            {worst.cacheHit < 0.5 && <WarningIcon />}
            low {formatPercent(worst.cacheHit)} ·{' '}
            {days === 1 ? formatTime(worst.start) : formatDayAt(worst.start)}
          </span>
        ) : (
          <span>Too few requests for a low</span>
        )}
      </StatTile>
      <StatTile
        label="Per request"
        value={totals.requests ? formatUsd(totals.cost / totals.requests) : '—'}
      >
        <span>
          {formatCompact(sent)} in · {formatCompact(totals.output)} out
        </span>
      </StatTile>
      <StatTile label="Lifetime" value={formatUsd(lifetime.spend.cost)}>
        {lifetime.since !== undefined && (
          <span>since {formatDayAt(lifetime.since)}</span>
        )}
        {lifetime.compaction.cost > 0 && (
          <span>
            includes {formatUsd(lifetime.compaction.cost)} of compaction, which
            no window shows
          </span>
        )}
      </StatTile>
    </div>
  )
}
