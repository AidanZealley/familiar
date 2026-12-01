import {
  FILE_LIMITS,
  IMAGE_LIMITS,
  UploadError,
  type FamiliarSummary,
} from '@familiar-ai/client'
import { useRoomStore } from '@familiar-ai/client/react'
import { useEffect, useEffectEvent, useState } from 'react'
import { isImage, refusalOf } from '@/lib/attachments'
import {
  forget,
  keysOf,
  nextId,
  upload,
  type Attachment,
  type Draft,
} from '@/lib/outbox'
import { insertWords } from './insert'
import { completeMention } from './mentions'

const empty: Draft = { text: '', picked: [], attachments: [], note: false }

export const isEmpty = (draft: Draft) =>
  !draft.text.trim() && !draft.attachments.length

/** `draft` without the attachment `id`. */
const without = (draft: Draft, id: number): Draft => ({
  ...draft,
  attachments: draft.attachments.filter((each) => each.id !== id),
})

/**
 * The room's draft, and every change to it: the only writer of what's
 * typed, picked and attached. Each upload starts as it's attached,
 * in the outbox, under the attachment's key, and is the draft's until it's
 * taken to send; the draft's uploads go with it, as when the room changes.
 * `refused` says why the last files couldn't be attached, until more are
 * or the draft is taken.
 */
export const useDraft = () => {
  const store = useRoomStore()
  const [draft, setDraft] = useState<Draft>(empty)
  const [refused, setRefused] = useState<string>()
  const { text, attachments } = draft

  const forgetUploads = useEffectEvent(() => forget(keysOf(draft)))
  useEffect(() => () => forgetUploads(), [])

  /** Uploads `attachment`; if the daemon refuses it, it's removed, with why. */
  const startUpload = ({ id, file }: Attachment) =>
    upload(id, file, store).catch((error: unknown) => {
      setDraft((draft) => without(draft, id))
      setRefused(
        error instanceof UploadError && error.code
          ? refusalOf(file, error.code)
          : `That ${isImage(file) ? 'image' : 'file'} couldn't be uploaded.`,
      )
    })

  /**
   * Attaches what fits of `files`, each shown at once and uploading, and
   * says why any others weren't, or why none were: a note carries none.
   */
  const attach = (files: readonly File[]) => {
    if (!files.length) {
      return
    }
    if (draft.note) {
      setRefused('A note carries no attachments.')
      return
    }
    const room = (kind: boolean, count: number) =>
      Math.max(
        0,
        count - attachments.filter(({ file }) => isImage(file) === kind).length,
      )
    const images = files.filter(isImage)
    const others = files.filter((file) => !isImage(file))
    const fitting = others.filter(({ size }) => size <= FILE_LIMITS.bytes)
    const taken = [
      ...images.slice(0, room(true, IMAGE_LIMITS.count)),
      ...fitting.slice(0, room(false, FILE_LIMITS.count)),
    ]
    setRefused(
      fitting.length < others.length
        ? refusalOf(
            others.find((file) => !fitting.includes(file))!,
            'too-large',
          )
        : taken.length < files.length
          ? `A message takes up to ${IMAGE_LIMITS.count} images and ${FILE_LIMITS.count} files.`
          : undefined,
    )
    const added = taken.map((file) => ({ id: nextId(), file }))
    setDraft((draft) => ({
      ...draft,
      attachments: [...draft.attachments, ...added],
    }))
    added.forEach(startUpload)
  }

  return {
    draft,
    refused,
    /** Words or attachments, however far their uploads have got. */
    sendable: !isEmpty(draft),
    type: (text: string) => setDraft((draft) => ({ ...draft, text })),
    /** Puts `words` in place of what's selected, from `start` to `end`. */
    insert: (words: string, start: number, end: number) =>
      setDraft((draft) => ({
        ...draft,
        text: insertWords(draft.text, words, start, end).text,
      })),
    /** Completes the `@` being typed as `familiar`'s name. */
    mention: (familiar: FamiliarSummary) =>
      setDraft((draft) => ({
        ...draft,
        text: completeMention(draft.text, familiar),
        picked: [...draft.picked, familiar],
      })),
    /** Starts a mention at the end of what's typed. */
    startMention: () =>
      setDraft((draft) => ({
        ...draft,
        text: `${draft.text}${draft.text && !/\s$/.test(draft.text) ? ' ' : ''}@`,
      })),
    toggleNote: () => setDraft((draft) => ({ ...draft, note: !draft.note })),
    attach,
    /** Tries a failed upload again. */
    retry: (attachment: Attachment) => void startUpload(attachment),
    /** Removes an attachment, stopping its upload if it's running. */
    remove: (id: number) => {
      forget([id])
      setDraft((draft) => without(draft, id))
    },
    /** The draft to send, its words trimmed, leaving the composer empty. */
    take: () => {
      setDraft(empty)
      setRefused(undefined)
      return { ...draft, text: text.trim() }
    },
    /**
     * Makes `unsent` the draft, to change it before sending. A failed send
     * offers this only while the draft is empty, so it's never merged.
     */
    edit: (unsent: Draft) => {
      setDraft(unsent)
      setRefused(undefined)
    },
  }
}

/** The room's draft and its changes, as `useDraft` gives them. */
export type Drafting = ReturnType<typeof useDraft>
