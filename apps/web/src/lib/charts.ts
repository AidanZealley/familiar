/** Chart colour `n`, 1 to 8, from `--viz-n` in index.css. */
export const viz = (n: number) => `var(--viz-${n})`

/**
 * The surface a chart sits on, which touching marks are separated by: a gap
 * in its colour rather than a border on each mark. A card and a dialog have
 * their own.
 */
export const ON_CARD = 'var(--card)'
export const ON_POPOVER = 'var(--popover)'

/**
 * For a `ChartContainer`'s className: its legend swatches and tooltip
 * indicators are slightly rounded, and the UI is square.
 */
export const squareChart = '[&_*]:rounded-none!'
