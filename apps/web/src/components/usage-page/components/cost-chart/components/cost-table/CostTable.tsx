import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDayAt, formatPercent, formatTime, formatUsd } from '@/lib/format'
import type { CostTableProps } from './types'

/** The chart's numbers as a table, newest first, for reading and for screen readers. */
export const CostTable = ({ series, rows, hourly }: CostTableProps) => (
  <div className="max-h-72 overflow-y-auto">
    <Table>
      <TableHeader className="sticky top-0 bg-background">
        <TableRow>
          <TableHead>{hourly ? 'Hour' : 'Day'}</TableHead>
          {series.map(({ key, name }) => (
            <TableHead key={key} className="text-right">
              {name}
            </TableHead>
          ))}
          <TableHead className="text-right">Total</TableHead>
          <TableHead className="text-right">Cache hit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.toReversed().map((row) => (
          <TableRow key={row.start}>
            <TableCell>
              {hourly ? formatTime(row.start) : formatDayAt(row.start)}
            </TableCell>
            {series.map(({ key }) => (
              <TableCell key={key} className="text-right tabular-nums">
                {row[key] ? formatUsd(row[key]) : '—'}
              </TableCell>
            ))}
            <TableCell className="text-right tabular-nums">
              {formatUsd(row.total)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.cacheHit === null ? '—' : formatPercent(row.cacheHit)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
)
