import type { CostRow, ModelSeries } from '@/lib/usage'

export type CostTableProps = {
  series: ModelSeries[]
  rows: CostRow[]
  /** Each row is an hour, not a day. */
  hourly: boolean
}
