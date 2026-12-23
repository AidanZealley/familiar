import { randomInt } from 'node:crypto'
import { jsonFile } from '@familiar-ai/core/node'
import type {
  Display,
  DisplaysList,
  DisplayState,
  DisplayView,
} from '@familiar-ai/web/display'

/** Another display already has the name, which people and Familiars go by. */
export class NameTaken extends Error {}

/** An open screen, by the page or pages showing it. */
type Screen = { code: string; watchers: Set<(state: DisplayState) => void> }

/**
 * The home's screens: which there are, and what each is pointed at. The only
 * writer of a display's view, whoever asks for it to change, so the last to
 * ask wins and a screen just draws what it's told.
 */
export type Displays = {
  list(): DisplaysList
  /**
   * Tells `watcher` what `id` shows, now and at each change, until the
   * returned function is called. An open screen nobody has added gets a
   * number, and is forgotten once it closes.
   */
  watch(id: string, watcher: (state: DisplayState) => void): () => void
  /** Adds a screen, on Home, or changes what an added one is called. */
  save(id: string, about: Pick<Display, 'name' | 'location'>): void
  /** Points a display at `view`; false if there's no such display. */
  show(id: string, view: DisplayView): boolean
  /** Forgets a display. If its screen is open it shows a number again. */
  remove(id: string): void
}

const plain = (words: string) => words.replace(/\s+/g, '').toLowerCase()

/** Whether two names or locations sound the same: case and spaces don't. */
export const sameWords = (a: string, b: string) => plain(a) === plain(b)

/**
 * The installation's displays, at `path`, or in memory without one. The daemon
 * holds its data directory's lock, so it's the file's only writer.
 */
export function openDisplays(path?: string): Displays {
  const file = jsonFile<Record<string, Omit<Display, 'id'>>>(path, () => ({}))
  const screens = new Map<string, Screen>()
  // Saved before a display could show a computer.
  for (const { view } of Object.values(file.value)) {
    if (view.kind === 'familiar') {
      view.computer ??= null
    }
  }

  const stateOf = (id: string, { code }: Screen): DisplayState => {
    const saved = file.value[id]
    return saved
      ? { kind: 'added', display: { id, ...saved } }
      : { kind: 'new', code }
  }
  const changed = (id: string) => {
    file.save()
    const screen = screens.get(id)
    screen?.watchers.forEach((watcher) => watcher(stateOf(id, screen)))
  }
  /** Four digits no other open screen shows. */
  const newCode = () => {
    const used = new Set([...screens.values()].map(({ code }) => code))
    let code: string
    do {
      code = String(randomInt(1000, 10_000))
    } while (used.has(code))
    return code
  }

  return {
    list: () => ({
      displays: Object.entries(file.value).map(([id, saved]) => ({
        id,
        ...saved,
        online: screens.has(id),
      })),
      waiting: [...screens]
        .filter(([id]) => !file.value[id])
        .map(([id, { code }]) => ({ id, code })),
    }),
    watch: (id, watcher) => {
      const screen = screens.get(id) ?? {
        code: newCode(),
        watchers: new Set(),
      }
      screens.set(id, screen)
      screen.watchers.add(watcher)
      watcher(stateOf(id, screen))
      return () => {
        screen.watchers.delete(watcher)
        // Only its own: it may have closed already and opened again.
        if (!screen.watchers.size && screens.get(id) === screen) {
          screens.delete(id)
        }
      }
    },
    save: (id, { name, location }) => {
      const taken = Object.entries(file.value).some(
        ([other, saved]) => other !== id && sameWords(saved.name, name),
      )
      if (taken) {
        throw new NameTaken(`There's already a display called ${name}.`)
      }
      file.value[id] = {
        name,
        location,
        view: file.value[id]?.view ?? { kind: 'home' },
      }
      changed(id)
    },
    show: (id, view) => {
      const saved = file.value[id]
      if (!saved) {
        return false
      }
      saved.view = view
      changed(id)
      return true
    },
    remove: (id) => {
      delete file.value[id]
      changed(id)
    },
  }
}
