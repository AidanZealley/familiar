import type { RoomSummary } from '@familiar-ai/client'
import type { DictateButtonProps } from '../dictate-button/types'

export type ComposerActionsProps = {
  room: RoomSummary
  /** The draft goes as a note. */
  note: boolean
  /** The draft has images or files, which a note can't carry. */
  hasAttachments: boolean
  /** Send is offered and can be pressed. */
  sendable: boolean
  /** Stop is offered in place of Send. */
  showStop: boolean
  /** Dictating, where there's a voice service for it. */
  dictate?: DictateButtonProps
  onAttach(files: File[]): void
  onMention(): void
  onToggleNote(): void
  onStop(): void
}
