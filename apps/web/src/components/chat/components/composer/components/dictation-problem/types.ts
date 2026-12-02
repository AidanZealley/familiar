export type DictationProblemProps = {
  message: string
  /** Tries the recording again, if there's one to try. */
  onRetry?(): void
  onDismiss(): void
}
