export type MarkerLabelProps = {
  text: string
  /** Which line under the bar it sits on, so close markers don't collide. */
  row: number
  /** Written to the left of its line, for one near the bar's end. */
  flip?: boolean
  /** Set by the reference line this labels. */
  viewBox?: { x?: number; y?: number; height?: number }
}
