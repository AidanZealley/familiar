import type { CSSProperties } from 'react'
import type { PageColours } from '@/lib/page-colours'

/**
 * A Familiar's colours for its page, with `--paper` for what covers part of it
 * and `--divider` as faint as the app's borders.
 */
export const pageStyle = ({ paper, ink }: PageColours) =>
  ({
    background: paper,
    color: ink,
    '--paper': paper,
    '--ink': ink,
    '--tint': `color-mix(in srgb, ${ink} 15%, transparent)`,
    '--divider': `color-mix(in srgb, ${ink} 15%, transparent)`,
  }) as CSSProperties
