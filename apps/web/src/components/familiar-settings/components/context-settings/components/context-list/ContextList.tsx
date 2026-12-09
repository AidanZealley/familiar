import { formatAgo, formatCompact, formatPercent } from '@/lib/format'
import { contextSegments, extrasOf, modeLabel } from '@/lib/context'
import type { ContextListProps } from './types'

/** The bar's numbers: each part, the extras, and the estimate beside the measured input. */
export const ContextList = ({ use }: ContextListProps) => {
  const extras = extrasOf(use)
  const whole = Math.max(use.measured?.tokens ?? 0, use.estimated) || 1

  return (
    <dl className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1.5 text-sm">
      {contextSegments(use).map((segment) => (
        <div key={segment.key} className="col-span-full grid grid-cols-subgrid">
          <dt>
            {segment.label}
            {segment.mode && (
              <span className="text-muted-foreground">
                {' '}
                · {modeLabel(segment.mode)}
              </span>
            )}
          </dt>
          <dd className="text-right text-muted-foreground tabular-nums">
            {formatPercent(segment.tokens / whole)}
          </dd>
          <dd className="min-w-12 text-right tabular-nums">
            {formatCompact(segment.tokens)}
          </dd>
        </div>
      ))}
      {extras > 0 && (
        <div className="col-span-full grid grid-cols-subgrid">
          <dt>
            Per-request extras{' '}
            <span className="text-muted-foreground">(mostly recall notes)</span>
          </dt>
          <dd className="text-right text-muted-foreground tabular-nums">
            {formatPercent(extras / whole)}
          </dd>
          <dd className="min-w-12 text-right tabular-nums">
            {formatCompact(extras)}
          </dd>
        </div>
      )}
      <div className="col-span-full grid grid-cols-subgrid border-t pt-1.5">
        <dt>Parts, estimated</dt>
        <dd />
        <dd className="min-w-12 text-right tabular-nums">
          {formatCompact(use.estimated)}
        </dd>
      </div>
      {use.measured && (
        <div className="col-span-full grid grid-cols-subgrid font-medium">
          <dt>
            Last request, measured{' '}
            <span className="font-normal text-muted-foreground">
              · {formatAgo(use.measured.at)}
            </span>
          </dt>
          <dd />
          <dd className="min-w-12 text-right tabular-nums">
            {formatCompact(use.measured.tokens)}
          </dd>
        </div>
      )}
    </dl>
  )
}
