export type SettingsFooterProps = {
  /** Whether there's a valid change to save. */
  canSave: boolean
  /** Whether a save is under way. */
  saving: boolean
  /** Puts the form back as it was; Discard shows only while it's given. */
  onDiscard?: () => void
}
