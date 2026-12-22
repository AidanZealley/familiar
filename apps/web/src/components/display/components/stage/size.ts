import { createContext, use, useSyncExternalStore } from 'react'

/** Every display is drawn this wide, then scaled to the screen it's on. */
export const STAGE_WIDTH = 960

export type StageSize = {
  /** As tall as the screen's shape makes it: 480 on an Echo Show 5, 540 on a TV. */
  height: number
  /** How much larger the screen shows it. */
  scale: number
  /** Someone can tap or click it. A TV's screen only shows. */
  touch: boolean
}

export const StageContext = createContext<StageSize>({
  height: 480,
  scale: 1,
  touch: true,
})

export const useStage = () => use(StageContext)

const subscribe = (listener: () => void) => {
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}

/** The stage's height and scale for the window as it is. */
export const useFit = () => {
  const width = useSyncExternalStore(subscribe, () => window.innerWidth)
  const windowHeight = useSyncExternalStore(subscribe, () => window.innerHeight)
  // A tall window, such as a phone's, keeps a screen's shape in its middle.
  const height = Math.round(
    Math.min(720, Math.max(400, (STAGE_WIDTH * windowHeight) / width)),
  )
  return {
    height,
    scale: Math.min(width / STAGE_WIDTH, windowHeight / height),
  }
}

/** Nothing to point with, as on a TV. A display doesn't change this while it runs. */
export const canTouch = () => !window.matchMedia('(any-pointer: none)').matches
