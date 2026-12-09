import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  filterFn_equals,
  tableFeatures,
} from '@tanstack/react-table'
import type { UsageRequest } from '@familiar-ai/client'
import { cn } from 'cn'
import { formatCompact, formatDateTime, formatUsd } from '@/lib/format'
import { cacheHitRate } from '@/lib/usage'
import { FamiliarName } from './components/familiar-name'
import { KindCell } from './components/kind-cell'
import { RequestDetail } from './components/request-detail'
import { modelLabel } from './modelLabel'

/** Filtered by Familiar and kind, from the rows loaded so far. */
export const features = tableFeatures({
  columnFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: { equals: filterFn_equals },
})

const column = createColumnHelper<typeof features, UsageRequest>()

/** A chat call whose prompt barely cached: it resent a long prefix at full price. */
const isCold = (request: UsageRequest) =>
  request.kind === 'chat' && (cacheHitRate(request) ?? 1) < 0.5

export const columns = column.columns([
  column.accessor('at', {
    id: 'time',
    header: 'Time',
    cell: (info) => formatDateTime(info.getValue()),
  }),
  column.accessor('familiar', {
    header: 'Familiar',
    filterFn: 'equals',
    cell: (info) => <FamiliarName id={info.getValue()} />,
  }),
  column.accessor('kind', {
    header: 'Kind',
    filterFn: 'equals',
    cell: (info) => <KindCell request={info.row.original} />,
  }),
  column.accessor((request) => modelLabel(request), {
    id: 'model',
    header: 'Model',
  }),
  column.accessor((request) => request.input + request.cacheWrite, {
    id: 'input',
    header: 'Input',
    cell: (info) => formatCompact(info.getValue()),
  }),
  column.accessor('cacheRead', {
    id: 'cached',
    header: 'Cached',
    cell: (info) => (
      <span
        className={cn(
          isCold(info.row.original) && 'text-amber-600 dark:text-amber-400',
        )}
      >
        {info.getValue() ? formatCompact(info.getValue()) : '—'}
      </span>
    ),
  }),
  column.accessor('output', {
    header: 'Output',
    cell: (info) => formatCompact(info.getValue()),
  }),
  column.accessor('cost', {
    header: 'Cost',
    cell: (info) => formatUsd(info.getValue()),
  }),
  // A phone folds each row to two lines: who, what and cost, then this.
  column.display({
    id: 'detail',
    header: 'Detail',
    cell: (info) => <RequestDetail request={info.row.original} />,
  }),
])
