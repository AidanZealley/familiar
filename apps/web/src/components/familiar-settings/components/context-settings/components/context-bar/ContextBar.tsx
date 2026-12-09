import { useId, useMemo } from 'react'
import { Bar, BarChart, ReferenceLine, XAxis, YAxis } from 'recharts'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { ON_POPOVER, squareChart, viz } from '@/lib/charts'
import {
  contextSegments,
  extrasOf,
  modeLabel,
  PART_COLOURS,
} from '@/lib/context'
import { formatCompact } from '@/lib/format'
import { MarkerLabel } from './components/marker-label'
import type { ContextBarProps } from './types'

const BAR = 28

/**
 * One bar of what the next request sends: each part, each MCP server, then
 * the gap to the measured input hatched as per-request extras. Dashed
 * lines mark what compaction keeps, where it starts and the limit.
 */
export const ContextBar = ({ use, scale }: ContextBarProps) => {
  const hatch = `hatch-${useId().replace(/:/g, '')}`
  const segments = useMemo(() => contextSegments(use), [use])
  const extras = extrasOf(use)
  const { limits } = use
  const drawn = use.estimated + extras
  const width = limits
    ? Math.max(scale === 'window' ? limits.contextWindow : limits.limit, drawn)
    : drawn

  const config = useMemo(
    (): ChartConfig => ({
      ...Object.fromEntries(
        segments.map(({ key, kind, label, mode }) => [
          key,
          {
            label: mode ? `${label} · ${modeLabel(mode)}` : label,
            color: viz(PART_COLOURS[kind]),
          },
        ]),
      ),
      extras: {
        label: 'Per-request extras',
        icon: () => (
          <span
            aria-hidden
            className="size-2 shrink-0 border border-border"
            style={{
              background:
                'repeating-linear-gradient(135deg, var(--muted-foreground) 0 1px, transparent 1px 3px)',
            }}
          />
        ),
      },
    }),
    [segments],
  )
  const row = useMemo(
    () => ({
      name: 'context',
      ...Object.fromEntries(segments.map(({ key, tokens }) => [key, tokens])),
      extras,
    }),
    [segments, extras],
  )
  const markers = limits
    ? [
        {
          at: limits.keepRecent,
          text: `kept ${formatCompact(limits.keepRecent)}`,
          row: 0,
        },
        {
          at: limits.backgroundStart,
          text: `compacts from ${formatCompact(limits.backgroundStart)}`,
          row: 1,
        },
        {
          at: limits.limit,
          text: `limit ${formatCompact(limits.limit)}`,
          row: 0,
        },
      ].filter((marker) => marker.at <= width)
    : []

  return (
    <ChartContainer
      config={config}
      className={`aspect-auto h-48 w-full ${squareChart}`}
    >
      <BarChart
        data={[row]}
        layout="vertical"
        margin={{ top: 4, right: 8, bottom: 36, left: 8 }}
      >
        <defs>
          <pattern
            id={hatch}
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="4" height="4" fill="var(--muted)" />
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="4"
              stroke="var(--muted-foreground)"
              strokeWidth="2"
            />
          </pattern>
        </defs>
        <XAxis type="number" hide domain={[0, width]} />
        <YAxis type="category" dataKey="name" hide />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent hideLabel />}
        />
        <ChartLegend
          verticalAlign="top"
          content={
            <ChartLegendContent
              verticalAlign="top"
              className="flex-wrap justify-start gap-x-4 gap-y-1"
            />
          }
        />
        {segments.map(({ key }) => (
          <Bar
            key={key}
            dataKey={key}
            stackId="context"
            fill={`var(--color-${key})`}
            stroke={ON_POPOVER}
            strokeWidth={1}
            barSize={BAR}
            radius={0}
          />
        ))}
        {extras > 0 && (
          <Bar
            dataKey="extras"
            stackId="context"
            fill={`url(#${hatch})`}
            stroke={ON_POPOVER}
            strokeWidth={1}
            barSize={BAR}
            radius={0}
          />
        )}
        {markers.map((marker) => (
          <ReferenceLine
            key={marker.text}
            x={marker.at}
            stroke="var(--muted-foreground)"
            strokeDasharray="3 3"
            label={
              <MarkerLabel
                text={marker.text}
                row={marker.row}
                flip={marker.at / width > 0.7}
              />
            }
          />
        ))}
      </BarChart>
    </ChartContainer>
  )
}
