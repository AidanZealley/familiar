import type { FamiliarSummary } from '@familiar-ai/client'
import { queryOptions } from '@tanstack/react-query'
import { hueOf, imageUrl, type Portrait } from './avatars'
import { COLOURS } from './characters'

/** A Familiar's page on a display: the colour it fills, and the text's on it. */
export type PageColours = { paper: string; ink: string }

/** Also a portrait's outlines, near enough. */
export const DARK_INK = '#0b0d0e'

type RGB = readonly [number, number, number]

/** Black or white, whichever reads better on `colour`, by WCAG's luminance. */
const inkOn = (colour: RGB) => {
  const [r, g, b] = colour.map((part) => {
    const value = part / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? DARK_INK : '#fff'
}

/** The largest group of `items` that share a key. */
const largest = <T>(items: readonly T[], keyOf: (item: T) => string) => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups.values()].toSorted((a, b) => b.length - a.length)[0]!
}

const SIZE = 32
/** Portraits' shoulders often touch the sides, so only their upper half counts. */
const SIDE = 15

/**
 * The colours of a page that carries on from a 32×32 picture, as RGBA bytes:
 * the most common colour along its top and upper sides, near shades counting
 * as one. Undefined when those are mostly see-through, as there's no
 * background to carry on.
 */
export const coloursAround = (
  pixels: ArrayLike<number>,
): PageColours | undefined => {
  const at = (x: number, y: number) => {
    const start = (y * SIZE + x) * 4
    return {
      colour: [pixels[start]!, pixels[start + 1]!, pixels[start + 2]!] as RGB,
      seen: pixels[start + 3]! > 127,
    }
  }
  const along = (length: number, pixel: (i: number) => ReturnType<typeof at>) =>
    Array.from({ length }, (_, i) => pixel(i))
  const edge = [
    ...along(SIZE, (x) => at(x, 0)),
    ...along(SIDE, (y) => at(0, y + 1)),
    ...along(SIDE, (y) => at(SIZE - 1, y + 1)),
  ]
  const seen = edge.filter((pixel) => pixel.seen).map(({ colour }) => colour)
  if (seen.length < edge.length / 2) {
    return undefined
  }
  const shades = largest(seen, (colour) =>
    colour.map((part) => part >> 5).join(),
  )
  const [colour] = largest(shades, (shade) => shade.join())
  return { paper: `rgb(${colour!.join()})`, ink: inkOn(colour!) }
}

/** How far apart two of a pixel's values can be and still look the same. */
const SHADE = 24

/**
 * Keeps only what really moves between a strip's two frames, given as RGBA
 * bytes: some portraits shade every pixel a little differently in each, which
 * shimmers at the size of a page. Changes the strip it's given.
 */
export const steady = (strip: Uint8ClampedArray) => {
  for (let first = 0; first < strip.length; first += 4) {
    if ((first / 4) % (SIZE * 2) >= SIZE) {
      continue
    }
    const second = first + SIZE * 4
    const near = [0, 1, 2, 3].every(
      (part) => Math.abs(strip[first + part]! - strip[second + part]!) <= SHADE,
    )
    if (near) {
      strip.copyWithin(second, first, first + 4)
    }
  }
}

/** A portrait as a page uses it: its strip, as a URL, and its page's colours. */
export type ReadPortrait = { strip: string; colours: PageColours | undefined }

/** Reads the owner's portrait `name`. */
const readPortrait = async (name: string): Promise<ReadPortrait> => {
  const picture = new Image()
  picture.src = imageUrl(name)
  await picture.decode()
  const canvas = document.createElement('canvas')
  canvas.width = SIZE * 2
  canvas.height = SIZE
  const context = canvas.getContext('2d')!
  context.drawImage(picture, 0, 0)
  const colours = coloursAround(context.getImageData(0, 0, SIZE, SIZE).data)
  const strip = context.getImageData(0, 0, SIZE * 2, SIZE)
  steady(strip.data)
  context.putImageData(strip, 0, 0)
  return { strip: canvas.toDataURL(), colours }
}

/** Each portrait, by name; one that can't be read isn't there. */
export const portraitsQuery = (names: readonly string[]) =>
  queryOptions({
    queryKey: ['portraits-read', ...names],
    queryFn: async () =>
      Object.fromEntries(
        await Promise.all(
          names.map(async (name) => [
            name,
            await readPortrait(name).catch(() => undefined),
          ]),
        ),
      ) as Record<string, ReadPortrait | undefined>,
    staleTime: Infinity,
  })

/** The colours `familiar`'s page takes from its portrait. */
export const coloursOf = (
  familiar: Pick<FamiliarSummary, 'id'>,
  portrait: Portrait,
  read: ReadPortrait | undefined,
): PageColours =>
  read?.colours ?? {
    paper:
      portrait.kind === 'character'
        ? COLOURS[portrait.colour % COLOURS.length]!
        : hueOf(familiar),
    ink: DARK_INK,
  }
