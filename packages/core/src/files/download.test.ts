import { expect, test } from 'vitest'
import { testHost } from '../testing.ts'
import { createHttpApi } from '../http/index.ts'
import { attachmentNamed } from './download.ts'

test('a file only ever downloads, to those who can read the room, until it is gone', async () => {
  let reads = 0
  const page = '<script>alert(1)</script>'
  const host = await testHost({
    files: {
      save: async () => {
        throw new Error('Not here.')
      },
      open: async (id) =>
        id === 'f1'
          ? {
              id,
              name: 'page.html',
              size: page.length,
              bytes: (async function* () {
                reads++
                yield new TextEncoder().encode(page)
              })(),
            }
          : undefined,
    },
  })
  const workspace = host.workspace()
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const dm = await workspace.rooms.dm(ada.id, 'sam')
  const as = (id: string, allowed = true) =>
    createHttpApi(workspace, {
      authenticate: () => ({ id, name: id }),
      allow: (_author, operation) => allowed && operation === 'rooms.history',
    })
  const path = `/rooms/${dm}/files/f1`

  const head = await as('sam').request(path, { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(reads).toBe(0)
  const response = await as('sam').request(path)
  expect(Object.fromEntries(response.headers)).toMatchObject({
    'content-type': 'application/octet-stream',
    'content-length': String(page.length),
    'content-disposition': expect.stringMatching(/^attachment; /),
    'x-content-type-options': 'nosniff',
  })
  expect(await response.text()).toBe(page)

  expect((await as('sam').request(`/rooms/${dm}/files/f2`)).status).toBe(404)
  // Someone else's DM, and someone the host refuses.
  expect((await as('kim').request(path)).status).toBe(404)
  expect((await as('sam', false).request(path)).status).toBe(403)
})

test.each([
  ['part.stl', 'part.stl', 'part.stl'],
  ['Krabi\u010dka (1).stl', 'Krabi_ka (1).stl', 'Krabi%C4%8Dka%20%281%29.stl'],
  ['a"\r\nX-Evil: 1', 'a_X-Evil: 1', 'a%22X-Evil%3A%201'],
  ['../../etc/passwd', '.._.._etc_passwd', '.._.._etc_passwd'],
  // Reads as "invoice exe.pdf" with its direction character.
  ['invoice\u202efdp.exe', 'invoicefdp.exe', 'invoicefdp.exe'],
  ['\ud800', 'file', 'file'],
])('%j is named safely in the header', (name, ascii, encoded) => {
  expect(attachmentNamed(name)).toBe(
    `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
  )
})
