import { InlineCodemodeSandbox } from '@earendil-works/pi-codemode/portable'
import quickjs from 'quickjs-wasi/quickjs.wasm?url'

let loading: Promise<object> | undefined

/**
 * Runs code mode's scripts on the page's thread. QuickJS is fetched when
 * the first script runs, so a page that never runs one never downloads it.
 */
export const codemodeSandbox = () =>
  new InlineCodemodeSandbox({
    // Awaited only by a script's start: a thenable that starts the fetch then.
    wasm: {
      then: (
        resolve: (module: object) => void,
        reject: (error: unknown) => void,
      ) =>
        (loading ??= WebAssembly.compileStreaming(fetch(quickjs))).then(
          resolve,
          reject,
        ),
    },
  })
