/**
 * What the daemon says about displays: the home's screens that each show one
 * Familiar at a time. Types only, shared with the daemon, which keeps them.
 */
import type { ComputerPart } from '@familiar-ai/computer'

/** What a display is pointed at. The messages themselves stay in the chat. */
export type DisplayView =
  | { kind: 'home' }
  | {
      kind: 'familiar'
      familiar: number
      /** The part of its computer to show when its reply shows nothing. */
      computer: ComputerPart | null
      /**
       * When it goes Home, in epoch milliseconds, as speaking to the Familiar
       * put it here. Only the daemon sets it; without it, it stays.
       */
      until?: number
    }

export type Display = {
  /** Made by the screen and kept in its browser. */
  id: string
  name: string
  /** Where it is, as a voice device there would say: `Kitchen`. */
  location: string
  view: DisplayView
  /**
   * Goes up each time it's told what to show, even the same again, and not when
   * it's renamed or its screen reconnects.
   */
  shown: number
}

/** What a screen is told of itself: its number until it's added, then all of it. */
export type DisplayState =
  { kind: 'new'; code: string } | { kind: 'added'; display: Display }

export type DisplaysList = {
  displays: (Display & { online: boolean })[]
  /** Open screens that haven't been added, by the number each one shows. */
  waiting: { id: string; code: string }[]
  /** Rooms something can listen in, to offer as a display's location. */
  rooms: string[]
}
