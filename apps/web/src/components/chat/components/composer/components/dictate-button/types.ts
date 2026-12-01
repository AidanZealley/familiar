import type { Dictation } from '../../useDictation'

export type DictateButtonProps = {
  status: Dictation['status']
  onStart(): void
  onStop(): void
}
