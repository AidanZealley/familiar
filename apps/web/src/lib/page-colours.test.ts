import { expect, test } from 'vitest'
import { coloursAround, DARK_INK, steady } from './page-colours'

type Pixel = readonly [number, number, number, number]
const picture = (at: (x: number, y: number) => Pixel) =>
  Array.from({ length: 32 * 32 }, (_, i) =>
    at(i % 32, Math.floor(i / 32)),
  ).flat()

const teal: Pixel = [109, 194, 202, 255]
const navy: Pixel = [20, 12, 28, 255]
const clear: Pixel = [0, 0, 0, 0]

test("a page carries on a portrait's background, whatever its shoulders touch", () => {
  expect(coloursAround(picture((_, y) => (y > 16 ? navy : teal)))).toEqual({
    paper: 'rgb(109,194,202)',
    ink: DARK_INK,
  })
})

test('near shades count as one background, taking its most common', () => {
  const shaded = picture((x, y) =>
    y > 0
      ? [100 + (y % 3), 60, 90, 255]
      : x < 12
        ? [250, 250, 250, 255]
        : [101, 60, 90, 255],
  )
  expect(coloursAround(shaded)).toEqual({
    paper: 'rgb(101,60,90)',
    ink: '#fff',
  })
})

test('dark backgrounds get light words, and see-through ones have no colour', () => {
  expect(coloursAround(picture(() => navy))?.ink).toBe('#fff')
  expect(coloursAround(picture((x) => (x > 27 ? teal : clear)))).toBeUndefined()
})

test("a strip's second frame keeps only what really moves", () => {
  // Each row is the first frame's 32 pixels, then the second's.
  const strip = new Uint8ClampedArray(
    Array.from({ length: 64 * 32 }, (_, i) =>
      i % 64 < 32 ? teal : i === 40 ? navy : [115, 190, 200, 255],
    ).flat(),
  )
  steady(strip)
  const at = (i: number) => [...strip.subarray(i * 4, i * 4 + 4)]
  expect([at(0), at(40), at(41)]).toEqual([teal, navy, teal])
})
