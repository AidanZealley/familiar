import { ChartBarIcon, TableIcon } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { ON_CARD, squareChart, viz } from '@/lib/charts'
import {
  formatDayAt,
  formatPercent,
  formatTime,
  formatUsd,
  formatUsdAxis,
} from '@/lib/format'
import { costChart, type CostRow, type SeriesKey } from '@/lib/usage'
import { CostTable } from './components/cost-table'
import type { CostChartProps } from './types'

/**
 * What the window cost, per day (per hour for one day), stacked by model,
 * with each model's total in the legend. A model keeps its colour by name.
 * The table behind its toggle has the same numbers.
 */
export const CostChart = ({ summary }: CostChartProps) => {
  const { series, rows } = useMemo(() => costChart(summary), [summary])
  const [table, setTable] = useState(false)
  const hourly = summary.days === 1
  const unit = hourly ? 'hour' : 'day'
  const axisUsd = formatUsdAxis(Math.max(...rows.map((row) => row.total), 0))
  const tick = (start: number) =>
    hourly ? formatTime(start) : formatDayAt(start)

  const config = useMemo(
    (): ChartConfig =>
      Object.fromEntries(
        series.map(({ key, name, cost }, i) => [
          key,
          {
            label: `${name} · ${formatUsd(cost)}`,
            color: key === 'other' ? 'var(--muted-foreground)' : viz(i + 1),
          },
        ]),
      ),
    [series],
  )
  const names = useMemo(
    () => new Map(series.map(({ key, name }) => [key, name])),
    [series],
  )

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Cost per {unit}, by model</CardTitle>
        <CardAction>
          <Button
            variant="outline"
            size="sm"
            aria-pressed={table}
            onClick={() => setTable(!table)}
          >
            {table ? <ChartBarIcon /> : <TableIcon />}
            {table ? 'Chart' : 'Table'}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {table ? (
          <CostTable series={series} rows={rows} hourly={hourly} />
        ) : (
          <ChartContainer
            config={config}
            className={`aspect-auto h-64 w-full ${squareChart}`}
          >
            <BarChart
              // Recharts types a row's series keys from its own fields.
              data={rows as Record<string, unknown>[]}
              margin={{ left: 0, right: 0, top: 8 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="start"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
                tickFormatter={tick}
              />
              <YAxis
                width={52}
                tickLine={false}
                axisLine={false}
                tickFormatter={axisUsd}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, payload) => {
                      const row = payload[0]?.payload as CostRow | undefined
                      return (
                        row && (
                          <div className="flex flex-col gap-0.5">
                            <span>
                              {hourly
                                ? `${formatDayAt(row.start)}, ${formatTime(row.start)}`
                                : formatDayAt(row.start)}
                            </span>
                            <span className="font-normal text-muted-foreground">
                              {formatUsd(row.total)} · {row.requests} requests
                              {row.cacheHit !== null &&
                                ` · ${formatPercent(row.cacheHit)} cached`}
                            </span>
                          </div>
                        )
                      )
                    }}
                    formatter={(value, key, item) => (
                      <>
                        <span
                          className="size-2 shrink-0"
                          style={{ background: item.color }}
                        />
                        <span className="flex-1 text-muted-foreground">
                          {names.get(key as SeriesKey) ?? String(key)}
                        </span>
                        <span className="font-medium tabular-nums">
                          {formatUsd(Number(value))}
                        </span>
                      </>
                    )}
                  />
                }
              />
              <ChartLegend
                content={
                  <ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />
                }
              />
              {series.map(({ key }) => (
                <Bar
                  key={key}
                  dataKey={String(key)}
                  stackId="cost"
                  fill={`var(--color-${key})`}
                  stroke={ON_CARD}
                  strokeWidth={1}
                  maxBarSize={24}
                  radius={0}
                />
              ))}
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
