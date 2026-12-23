import type { FamiliarSummary } from '@familiar-ai/client'
import type { ComputerPart } from '@familiar-ai/computer'
import type { Portrait } from '@/lib/avatars'
import type { Media } from '@/lib/latest-message'
import type { PageColours } from '@/lib/page-colours'

/** A Familiar as a display draws it. */
export type Character = {
  familiar: FamiliarSummary
  portrait: Portrait
  /** Its image's two frames side by side, as a URL, if it has one. */
  strip?: string
  colours: PageColours
}

/** What fills a Familiar's page beside it: something it sent, or its computer. */
export type Shown = Media | { kind: 'computer'; part: ComputerPart }

/** What it's doing now: nothing, working something out, or writing a reply. */
export type Mood = 'idle' | 'thinking' | 'replying'
