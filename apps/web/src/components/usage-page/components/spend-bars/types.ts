export type SpendBar = {
  label: string
  cost: number
  requests: number
  cacheHit: number | null
}

export type SpendBarsProps = {
  title: string
  /** Each one's share of the window, the costliest first. */
  bars: SpendBar[]
}
