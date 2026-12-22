'use client'

import { Progress } from 'gencn'
import { defineBlock } from 'gencn/react'
import { Progress as Bar } from '@/components/ui/progress'

export const progressBlock = defineBlock(Progress, ({ props }) => {
  const { label, value } = props
  const percent =
    value === null || value === undefined
      ? undefined
      : Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="truncate">{label ?? '—'}</span>
        <span className="text-muted-foreground tabular-nums">
          {percent === undefined ? '—' : `${percent}%`}
        </span>
      </div>
      <Bar aria-label={label ?? 'Progress'} value={percent ?? 0} />
    </div>
  )
})
