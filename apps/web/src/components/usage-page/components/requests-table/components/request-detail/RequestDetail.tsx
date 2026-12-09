import { formatCompact, formatPercent, formatTime } from '@/lib/format'
import { cacheHitRate } from '@/lib/usage'
import { modelLabel } from '../../modelLabel'
import type { RequestDetailProps } from './types'

/** Everything the wide table's other columns show, on one line, for a phone. */
export const RequestDetail = ({ request }: RequestDetailProps) => {
  const hit = cacheHitRate(request)
  return (
    <>
      {[
        formatTime(request.at),
        modelLabel(request),
        `${formatCompact(request.input + request.cacheRead + request.cacheWrite)} in`,
        hit !== null && request.kind !== 'decision'
          ? `${formatPercent(hit)} cached`
          : undefined,
        `${formatCompact(request.output)} out`,
      ]
        .filter(Boolean)
        .join(' · ')}
    </>
  )
}
