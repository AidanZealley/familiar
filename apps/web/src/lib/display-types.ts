/**
 * What the daemon says about displays: the home's screens that each show one
 * Familiar at a time. Types only, shared with the daemon, which keeps them.
 */

/** What a display is pointed at. The messages themselves stay in the chat. */
export type DisplayView =
  { kind: 'home' } | { kind: 'familiar'; familiar: number }

export type Display = {
  /** Made by the screen and kept in its browser. */
  id: string
  name: string
  /** Where it is, as a voice device there would say: `Kitchen`. */
  location: string
  view: DisplayView
}

/** What a screen is told of itself: its number until it's added, then all of it. */
export type DisplayState =
  { kind: 'new'; code: string } | { kind: 'added'; display: Display }

export type DisplaysList = {
  displays: (Display & { online: boolean })[]
  /** Open screens that haven't been added, by the number each one shows. */
  waiting: { id: string; code: string }[]
}
