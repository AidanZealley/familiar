/** Good, working, needs a look, failed, or off. */
export type Tone = 'ok' | 'busy' | 'warn' | 'bad' | 'off'

export type StatusDotProps = {
  tone: Tone
  /**
   * It sits over an icon's corner: busy's hourglass gets a tinted chip so
   * its strokes don't run into the icon's.
   */
  onIcon?: boolean
  className?: string
}
