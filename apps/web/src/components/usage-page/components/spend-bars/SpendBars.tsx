import { Bar, BarChart, LabelList, XAxis, YAxis } from 'recharts'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { squareChart } from '@/lib/charts'
import { formatPercent, formatUsd } from '@/lib/format'
import type { SpendBar, SpendBarsProps } from './types'

// One measure in one colour: ink, so the label says what each bar is. No
// legend, which a single series doesn't need.
const config = {
  cost: {
    label: 'Cost',
    color: 'color-mix(in oklab, var(--foreground) 70%, transparent)',
  },
} satisfies ChartConfig

const ROW = 36

/** What each Familiar, or each kind of call, cost in the window, as bars. */
export const SpendBars = ({ title, bars }: SpendBarsProps) => (
  <Card size="sm">
    <CardHeader>
      <CardTitle>{title}</CardTitle>
    </CardHeader>
    <CardContent>
      {bars.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing in this window.</p>
      ) : (
        <ChartContainer
          config={config}
          className={`aspect-auto w-full ${squareChart}`}
          style={{ height: bars.length * ROW + 8 }}
        >
          <BarChart
            data={bars}
            layout="vertical"
            margin={{ left: 0, right: 56, top: 0, bottom: 0 }}
          >
            <XAxis type="number" hide domain={[0, 'dataMax']} />
            <YAxis
              type="category"
              dataKey="label"
              width={84}
              tickLine={false}
              axisLine={false}
              tickFormatter={(label: string) =>
                label.length > 12 ? `${label.slice(0, 11)}…` : label
              }
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  hideIndicator
                  labelKey="label"
                  labelFormatter={(_, payload) => {
                    const bar = payload[0]?.payload as SpendBar | undefined
                    return (
                      bar && (
                        <div className="flex flex-col gap-0.5">
                          <span>{bar.label}</span>
                          <span className="font-normal text-muted-foreground">
                            {bar.requests} requests
                            {bar.cacheHit !== null &&
                              ` · ${formatPercent(bar.cacheHit)} cached`}
                          </span>
                        </div>
                      )
                    )
                  }}
                  formatter={(value) => (
                    <span className="font-medium tabular-nums">
                      {formatUsd(Number(value))}
                    </span>
                  )}
                />
              }
            />
            <Bar
              dataKey="cost"
              fill="var(--color-cost)"
              radius={0}
              barSize={12}
            >
              <LabelList
                dataKey="cost"
                position="right"
                className="fill-foreground text-xs tabular-nums"
                formatter={(cost) => formatUsd(Number(cost))}
              />
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
    </CardContent>
  </Card>
)
