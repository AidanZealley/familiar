/**
 * `text` with `words` in place of what's selected, from `start` to `end`,
 * spaced from the words either side, and where the cursor goes after them.
 */
export function insertWords(
  text: string,
  words: string,
  start: number,
  end: number,
) {
  const before = text.slice(0, start)
  const after = text.slice(end)
  const inserted = [
    /\S$/.test(before) ? ' ' : '',
    words,
    // Nothing to space from punctuation that follows.
    /^[^\s.,;:!?)\]]/.test(after) ? ' ' : '',
  ].join('')
  return {
    text: before + inserted + after,
    cursor: before.length + inserted.length,
  }
}
