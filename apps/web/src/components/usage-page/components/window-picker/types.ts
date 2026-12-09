import type { WINDOWS } from '@/lib/usage'

export type UsageWindow = (typeof WINDOWS)[number]

export type WindowPickerProps = {
  value: UsageWindow
  onChange: (days: UsageWindow) => void
}
