export type DisplayFormProps = {
  id: string
  /** What it's called now; empty for a new screen. */
  name?: string
  location?: string
  /** Rooms with a voice device, to choose a location from. */
  rooms: string[]
  /** It's been added, so it can be renamed or removed. */
  added: boolean
  onDone: () => void
}
