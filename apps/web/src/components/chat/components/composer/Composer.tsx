import { composeMessage, type FamiliarSummary } from '@familiar-ai/client'
import { useRoomStore } from '@familiar-ai/client/react'
import { useMutation, useMutationState, useQuery } from '@tanstack/react-query'
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import { useMessageScroller } from '@/components/ui/message-scroller'
import { useIsTouch } from '@/lib/media'
import { send } from '@/lib/outbox'
import { voiceQuery } from '@/lib/voice'
import { titleOf, useFamiliars } from '@/lib/workspace'
import { ArchivedNotice } from './components/archived-notice'
import { ComposerActions } from './components/composer-actions'
import { ComposerNotice } from './components/composer-notice'
import { DictationProblem } from './components/dictation-problem'
import { DraftAttachments } from '../draft-attachments'
import { MentionMenu } from './components/mention-menu'
import { insertWords } from './insert'
import { suggestionsFor, toParts } from './mentions'
import type { ComposerProps } from './types'
import { useDictation } from './useDictation'

/**
 * Writing to a room: words, `@` mentions, images and files, sent as a message or
 * a note. The chat owns the draft, as `drafting`, so a failed send in the
 * transcript can be taken back into it; Send hands it to the outbox, which
 * shows it in the transcript until it's posted, and Stop stops the room.
 */
export const Composer = ({ room, busy, drafting, input }: ComposerProps) => {
  const familiars = useFamiliars()
  const store = useRoomStore()
  const { scrollToEnd } = useMessageScroller()
  const { draft, refused, sendable } = drafting
  const { text, note, attachments } = draft
  const title = titleOf(room, familiars)
  const focus = () => input.current?.focus()
  const stop = useMutation({
    mutationKey: ['composer'],
    mutationFn: () => store.stop(),
  })
  // The latest failure of the commands sharing the composer's key, the
  // model picker's too, until one succeeds.
  const error = useMutationState({
    filters: { mutationKey: ['composer'] },
    select: (mutation) => mutation.state.error,
  }).at(-1)

  const suggestions = suggestionsFor(room, familiars, text, note)

  const mention = (familiar: FamiliarSummary) => {
    drafting.mention(familiar)
    focus()
  }

  // Where the cursor is when the words arrive, as typing may have moved it.
  const insert = (words: string) => {
    const box = input.current
    if (!box) {
      return
    }
    const { value, selectionStart, selectionEnd } = box
    flushSync(() => drafting.insert(words, selectionStart, selectionEnd))
    const { cursor } = insertWords(value, words, selectionStart, selectionEnd)
    box.setSelectionRange(cursor, cursor)
    // On a phone, the keyboard would cover what was dictated.
    if (!touch) {
      box.focus()
    }
  }
  const { data: voice } = useQuery(voiceQuery)
  const touch = useIsTouch()
  const { dictation, ...dictate } = useDictation(insert)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (sendable) {
      const draft = drafting.take()
      send(
        room.id,
        draft,
        draft.note
          ? { text: draft.text }
          : composeMessage(toParts(draft.text, draft.picked)),
        store,
      )
      // The composer is inside the scroller, which takes a space typed or a
      // touch here for the reader scrolling away, and stops following.
      scrollToEnd()
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (suggestions[0] && (event.key === 'Tab' || event.key === 'Enter')) {
      event.preventDefault()
      mention(suggestions[0])
      return
    }
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches
    ) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
  }

  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files]
    // Pasted words win over a picture of them, as from a document.
    if (files.length && !event.clipboardData.types.includes('text/plain')) {
      event.preventDefault()
      drafting.attach(files)
    }
  }

  // Any files dropped here are the draft's, never the browser's to open.
  const onDrop = (event: DragEvent) => {
    const files = [...event.dataTransfer.files]
    if (files.length) {
      event.preventDefault()
      drafting.attach(files)
    }
  }

  if (room.kind === 'room' && room.archived) {
    return <ArchivedNotice />
  }

  return (
    <form
      onSubmit={submit}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
        }
      }}
      onDrop={onDrop}
      className="relative px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]"
    >
      {suggestions.length > 0 && (
        <MentionMenu familiars={suggestions} onPick={mention} />
      )}
      {(refused ?? error) && (
        <ComposerNotice tone="error">
          {refused ?? error?.message}
        </ComposerNotice>
      )}
      {dictation.status === 'failed' && (
        <DictationProblem
          message={dictation.message}
          onRetry={
            dictation.recording && (() => dictate.retry(dictation.recording!))
          }
          onDismiss={dictate.cancel}
        />
      )}
      {note && (
        <ComposerNotice tone="note">
          Sends as a note: context for{' '}
          {room.kind === 'dm' ? title : 'the Familiars here'}, with no reply.
        </ComposerNotice>
      )}
      {/* The input group dims itself while anything in it is disabled, as
          Send is while the box is empty; keep the same glass either way, so
          strong colours behind it don't swamp the placeholder. */}
      <InputGroup className="bg-background/80 backdrop-blur-xl has-disabled:bg-background/80 has-disabled:opacity-100 dark:bg-[color-mix(in_oklab,var(--color-input)_30%,var(--color-background))]/80 dark:has-disabled:bg-[color-mix(in_oklab,var(--color-input)_30%,var(--color-background))]/80">
        {attachments.length > 0 && (
          <InputGroupAddon align="block-start" className="p-0">
            <DraftAttachments
              attachments={attachments}
              onRetry={drafting.retry}
              onRemove={(id) => {
                drafting.remove(id)
                focus()
              }}
            />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={input}
          value={text}
          onChange={(event) => drafting.type(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          enterKeyHint="enter"
          aria-label={note ? `Note for ${title}` : `Message ${title}`}
          placeholder={note ? `Note for ${title}` : `Message ${title}`}
          rows={1}
          className="max-h-48 p-3 text-sm md:text-sm"
        />
        <ComposerActions
          room={room}
          note={note}
          hasAttachments={attachments.length > 0}
          sendable={sendable}
          dictate={
            voice?.ready
              ? {
                  status: dictation.status,
                  onStart: dictate.start,
                  onStop: dictate.stop,
                }
              : undefined
          }
          showStop={busy && !text.trim() && !attachments.length}
          onAttach={drafting.attach}
          onMention={() => {
            drafting.startMention()
            focus()
          }}
          onToggleNote={() => {
            drafting.toggleNote()
            focus()
          }}
          onStop={() => stop.mutate()}
        />
      </InputGroup>
    </form>
  )
}
