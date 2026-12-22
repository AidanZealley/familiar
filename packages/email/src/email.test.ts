import { expect, onTestFinished, test } from 'vitest'
import { email } from './index.ts'
import {
  japanese,
  mailServer,
  mixed,
  openEmail,
  plain,
  shopOrder,
} from './testing.ts'

const open = async () => {
  const mail = await mailServer()
  onTestFinished(() => mail.server.stop())
  const opened = await openEmail()
  onTestFinished(() => opened.workspace.dismiss())
  return { ...mail, ...opened }
}

/** The IDs a result lists. */
const idsIn = (result: string) =>
  [...result.matchAll(/^(\d\S+) \| /gm)].map(([, id]) => id!)

test('a mailbox is saved as it was tried, and its password goes nowhere else', async () => {
  const { server, mailbox, settings, tool } = await open()
  const { password, ...details } = mailbox
  expect(await tool('find_emails')).toContain('no mailbox')
  expect(await settings('GET')).toEqual({ status: 200, body: null })

  expect(
    await settings('PUT', { ...mailbox, password: 'wrong' }),
  ).toMatchObject({ status: 400, body: { error: /refused/ } })
  expect((await settings('GET')).body).toBeNull()

  expect((await settings('PUT', mailbox)).status).toBe(204)
  expect((await settings('GET')).body).toEqual(details)

  // Without the password, only the same server, port and username may use it.
  const sent: string[] = []
  server.on('trace', ({ data }) => sent.push(String(data)))
  for (const change of [
    { server: '127.0.0.1' },
    { port: 993 },
    { username: 'bo' },
  ]) {
    expect(await settings('PUT', { ...details, ...change })).toMatchObject({
      status: 400,
      body: { error: /Enter the password/ },
    })
  }
  expect(sent).toEqual([])
  const renamed = { ...details, address: 'ada@other.test' }
  expect((await settings('PUT', renamed)).status).toBe(204)
  const listed = await tool('find_emails')
  expect(listed).toContain('ada@other.test')
  expect(listed).not.toContain(password)

  expect((await settings('DELETE')).status).toBe(204)
  expect((await settings('GET')).body).toBeNull()
})

test('awkward emails read well, and stay unread', async () => {
  const { inbox, mailbox, settings, tool } = await open()
  await settings('PUT', mailbox)
  for (const raw of [shopOrder, mixed, japanese]) {
    inbox.addMessage('INBOX', { raw })
  }
  const [hi, menu, order] = idsIn(await tool('find_emails'))

  expect(await tool('read_email', { id: order! })).toContain(
    `To: ada@example.test
Arrived: `,
  )
  expect(
    (await tool('read_email', { id: order! })).split('\n\n').slice(2),
  ).toEqual([
    'On its way\nDesk lamp £24.00\nBulb £3.00',
    'Your code',
    'Use 481516 or track it [https://shop.test/o/1?a=1&b=2].',
  ])
  const menuText = await tool('read_email', { id: menu! })
  expect(menuText).toContain('From: Café <cafe@shop.test>')
  expect(menuText).toContain('Attachments: menu.pdf\n\nCrème brûlée')
  expect(menuText).not.toContain('another mail app')
  expect(await tool('read_email', { id: hi! })).toContain('こんにちは')

  expect(inbox.listMessages('INBOX').map(({ flags }) => flags)).toEqual([
    [],
    [],
    [],
  ])
})

test('a long email is read in parts that join up', async () => {
  const { inbox, mailbox, settings, tool } = await open()
  await settings('PUT', mailbox)
  const text = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\r\n')
  inbox.addMessage('INBOX', { raw: plain('Long', text) })
  const [id] = idsIn(await tool('find_emails'))

  let read = ''
  let offset: number | undefined = 0
  while (offset !== undefined) {
    const part = await tool('read_email', { id: id!, offset })
    const [, body, next] =
      /Subject: Long\n\n(.*?)(?:\n\nCharacters .* pass offset (\d+)\.)?$/s.exec(
        part,
      )!
    read += body
    offset = next === undefined ? undefined : Number(next)
  }
  expect(read).toBe(text.replaceAll('\r\n', '\n'))
})

test('paging misses and repeats nothing as mail comes and goes', async () => {
  const { inbox, mailbox, settings, tool } = await open()
  await settings('PUT', mailbox)
  for (let i = 1; i <= 45; i++) {
    inbox.addMessage('INBOX', { raw: plain(`Note ${i}`) })
  }
  const first = await tool('find_emails', { text: 'Note' })
  const seen = idsIn(first)
  const last = seen.at(-1)!
  // The page's last email goes, and another arrives.
  inbox.expungeMessages('INBOX', [Number(last.split('.')[0])])
  inbox.addMessage('INBOX', { raw: plain('Note 46') })
  for (let older = last; older;) {
    const page = idsIn(
      await tool('find_emails', { text: 'Note', older_than: older }),
    )
    seen.push(...page)
    older = page.at(-1) ?? ''
  }
  expect(seen.map((id) => Number(id.split('.')[0]))).toEqual(
    Array.from({ length: 45 }, (_, i) => 45 - i),
  )
})

test('an ID from before the server renumbered its emails opens nothing', async () => {
  const { inbox, mailbox, settings, tool } = await open()
  await settings('PUT', mailbox)
  inbox.addMessage('INBOX', { raw: plain('First', 'The first one') })
  const [id] = idsIn(await tool('find_emails'))
  inbox.resetUidValidity('INBOX')

  for (const result of [
    await tool('read_email', { id: id! }),
    await tool('find_emails', { older_than: id! }),
  ]) {
    expect(result).toContain('out of date')
    expect(result).not.toContain('First')
  }
})

test('an ID from one account opens nothing in another, though the server numbers both alike', async () => {
  const { server, inbox, mailbox, settings, tool } = await open()
  await settings('PUT', mailbox)
  inbox.addMessage('INBOX', { raw: plain('For Ada') })
  server.control
    .account('bo')
    .addMessage('INBOX', { raw: plain('For Bo', 'Only for Bo') })
  const [id] = idsIn(await tool('find_emails'))
  await settings('PUT', { ...mailbox, username: 'bo' })

  const result = await tool('read_email', { id: id! })
  expect(result).toContain('your mailbox has changed')
  expect(result).not.toContain('For Bo')
})

test('one plugin serves one workspace, so Familiars never share mailboxes', async () => {
  const plugin = email()
  const context = { watchFamiliars: () => {} }
  const close = await plugin.open!(context)
  expect(() => plugin.open!(context)).toThrow('its own email()')
  await close!()
  await plugin.open!(context)
})
