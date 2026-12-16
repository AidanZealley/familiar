export type NoticeMenuProps = {
  /** The notice's title, to name the button by. */
  title: string
  /** An announcement's offers to stop; a notice's, to see less. */
  announcement: boolean
  onSeeLess(): void
  onStop(): void
}
