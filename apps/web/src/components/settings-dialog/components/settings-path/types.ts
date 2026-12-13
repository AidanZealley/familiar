import type { SettingsCategory, SettingsPage } from '../../types'

export type SettingsPathProps = {
  category: SettingsCategory
  /** The page open within it. */
  page?: SettingsPage
  onShow(category: string, page?: string): void
}
