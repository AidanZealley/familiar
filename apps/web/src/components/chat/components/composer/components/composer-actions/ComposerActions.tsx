import {
  ArrowUpIcon,
  AtIcon,
  NoteIcon,
  SquareIcon,
} from '@phosphor-icons/react'
import { InputGroupAddon, InputGroupButton } from '@/components/ui/input-group'
import { ModelPicker } from '../../../model-picker'
import { AttachButton } from '../attach-button'
import { DictateButton } from '../dictate-button'
import type { ComposerActionsProps } from './types'

/**
 * The composer's row of controls: attach, the DM's model or a room's `@`,
 * then note, dictate and Send, or Stop while a Familiar replies and nothing's drafted.
 */
export const ComposerActions = ({
  room,
  note,
  hasAttachments,
  sendable,
  showStop,
  dictate,
  onAttach,
  onMention,
  onToggleNote,
  onStop,
}: ComposerActionsProps) => (
  <InputGroupAddon align="block-end" className="gap-1">
    {!note && <AttachButton onAttach={onAttach} />}
    {room.kind === 'dm' && <ModelPicker />}
    {room.kind === 'room' && (
      <InputGroupButton
        size="icon-sm"
        className="size-8"
        aria-label="Mention a Familiar"
        onClick={onMention}
      >
        <AtIcon />
      </InputGroupButton>
    )}
    <InputGroupButton
      size="icon-sm"
      className="ml-auto size-8"
      variant={note ? 'secondary' : 'ghost'}
      aria-label="Send as a note"
      aria-pressed={note}
      title={
        hasAttachments ? 'A note carries no attachments' : 'Send as a note'
      }
      disabled={hasAttachments}
      onClick={onToggleNote}
    >
      <NoteIcon weight={note ? 'fill' : 'regular'} />
    </InputGroupButton>
    {dictate && <DictateButton {...dictate} />}
    <InputGroupButton
      type={showStop ? 'button' : 'submit'}
      size="icon-sm"
      variant={showStop ? 'secondary' : 'default'}
      className="size-8"
      aria-label={showStop ? 'Stop' : 'Send'}
      disabled={!showStop && !sendable}
      onClick={showStop ? onStop : undefined}
    >
      {showStop ? <SquareIcon /> : <ArrowUpIcon />}
    </InputGroupButton>
  </InputGroupAddon>
)
