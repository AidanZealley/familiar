import type { SettingsCategory, SettingsPage } from '../../types'

export type CategoryBodyProps = {
  category: SettingsCategory
  /** The page open within it, which its content shows. */
  page?: SettingsPage
}
