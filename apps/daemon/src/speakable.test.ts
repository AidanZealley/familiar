import { expect, test } from 'vitest'
import { speakable } from './speakable.ts'

test.each([
  [
    '**Bold** and `code` and [a link](https://example.com).',
    'Bold and code and a link.',
  ],
  ['## Plan\n\n- Beans\n- *Garlic*!', 'Plan.\n\nBeans.\n\nGarlic!'],
  ['Run:\n\n```sh\nrm -rf x\n```\n\nDone.', 'Run:\n\nCode block.\n\nDone.'],
  ['| a | b |\n| - | - |\n| 1 | 2 |', 'Table.'],
  [
    'See https://www.example.com/a/b?c=d for more.',
    'See example.com for more.',
  ],
  ['Ask @[Juniper] about it.', 'Ask Juniper about it.'],
  ['One<br>line\nand another', 'Oneline and another.'],
  ['```\nonly code', 'Code block.'],
  ['---', ''],
])('reads %j', (markdown, spoken) => {
  expect(speakable(markdown)).toBe(spoken)
})
