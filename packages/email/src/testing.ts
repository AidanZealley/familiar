import { readFileSync } from 'node:fs'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { memorySecrets, openWorkspace } from '@familiar-ai/core'
import { replyTo } from '@familiar-ai/core/diagnostics'
import type { JsonObject } from '@familiar-ai/core/extensions'
import { createHttpApi } from '@familiar-ai/core/http'
import { createModels, type Context } from '@familiar-ai/core/models'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { MemoryStorage } from '@familiar-ai/core/storage/memory'
import imapkit, { type IMAPServerOptions } from 'imapkit'
import { email } from './index.ts'

// Made-up mail as shops and people really send it, for the tests,
// and a mail server and a workspace to read it with.

/** A message of `body`, whose headers and blank line `headers` ends with. */
const message = (headers: string[], ...body: string[]) =>
  [...headers, 'MIME-Version: 1.0', ...body].join('\r\n')

const from = (name: string, subject: string) => [
  `From: ${name}`,
  'To: ada@example.test',
  `Subject: ${subject}`,
]

/** A plain email of `text`. */
export const plain = (subject: string, text = 'Hello.') =>
  message(
    from('Bo <bo@example.test>', subject),
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
  )

/** HTML alone, laid out in tables, with padding and quoted-printable. */
export const shopOrder = message(
  from('Shop <orders@shop.test>', '=?utf-8?B?WW91ciBvcmRlciDinJM=?='),
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><head><style>.a{color:red}</style></head><body>',
  '<div style=3D"display:none">On its way&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;=E2=80=8B</div>',
  '<table><tr><td><img src=3D"https://shop.test/pixel.gif" alt=3D"pixel"></td></tr>',
  '<tr><td>Desk lamp</td><td>=C2=A324.00</td></tr>',
  '<tr><td>Bulb</td><td>=C2=A33.00</td></tr></table>',
  '<h2>Your code</h2><p>Use <b>481516</b> or ',
  '<a href=3D"https://shop.test/o/1?a=3D1&amp;b=3D2">track it</a>.</p>',
  '</body></html>',
)

/** A plain part that says nothing, HTML in Latin-1, and a file. */
export const mixed = message(
  from('Caf=?iso-8859-1?Q?=E9?= <cafe@shop.test>', 'Menu'),
  'Content-Type: multipart/mixed; boundary=out',
  '',
  '--out',
  'Content-Type: multipart/alternative; boundary=in',
  '',
  '--in',
  'Content-Type: text/plain',
  '',
  'Please use another mail app.',
  '--in',
  'Content-Type: text/html; charset=iso-8859-1',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('<p>Crème brûlée</p>', 'latin1').toString('base64'),
  '--in--',
  '--out',
  'Content-Type: application/pdf; name="menu.pdf"',
  'Content-Disposition: attachment; filename="menu.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0=',
  '--out--',
)

/** An email with another attached to it. */
export const forwarded = message(
  from('Bo <bo@example.test>', 'See attached'),
  'Content-Type: multipart/mixed; boundary=out',
  '',
  '--out',
  'Content-Type: text/plain',
  '',
  'Have a look.',
  '--out',
  'Content-Type: message/rfc822; name="old.eml"',
  'Content-Disposition: attachment; filename="old.eml"',
  '',
  plain('Old', 'Inside the attached one.'),
  '--out--',
)

/** Japanese in its old encoding. */
export const japanese = Buffer.concat([
  Buffer.from(
    message(
      from('Yuki <yuki@example.test>', 'Hi'),
      'Content-Type: text/plain; charset=iso-2022-jp',
      '',
      '',
    ),
  ),
  // こんにちは
  Buffer.from('1b244224332473244b2441244f1b2842', 'hex'),
])

/** A mail server with a mailbox for `ada`, whose certificate this process trusts. */
export async function mailServer({
  plugins = [],
  ...options
}: Omit<IMAPServerOptions, 'plugins'> & { plugins?: string[] } = {}) {
  const cert = readFileSync(
    new URL('./cert/server.crt', import.meta.resolve('imapkit/package.json')),
    'utf8',
  )
  setDefaultCACertificates([...getCACertificates('default'), cert])
  const server = imapkit({
    secureConnection: true,
    ...options,
    plugins: ['SPECIAL-USE', ...plugins],
    users: { ada: { password: 'secret' }, bo: { password: 'secret' } },
    storage: {
      INBOX: {},
      '': { folders: { Spam: { 'special-use': '\\Junk' } } },
    },
  })
  const port = await server.start(0, '127.0.0.1')
  return {
    server,
    inbox: server.control.account('ada'),
    mailbox: {
      address: 'ada@example.test',
      server: 'localhost',
      port,
      username: 'ada',
      password: 'secret',
    },
  }
}

const owner = { id: 'owner', name: 'Owner' }

/** A workspace with email and one Familiar using it, its settings routes and its tools. */
export async function openEmail() {
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const secrets = memorySecrets()
  const workspace = await openWorkspace({
    storage: new MemoryStorage(),
    secrets,
    models,
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    codemodeSandbox: new CodemodeSandbox(),
    plugins: [email()],
    defaultCapabilities: { plugins: ['email'] },
  })
  const { id } = await workspace.familiars.create({ name: 'Ada' })
  const api = createHttpApi(workspace, {
    authenticate: () => owner,
    allow: () => true,
  })
  const room = (await workspace.rooms.get(
    await workspace.rooms.dm(id, owner.id),
  ))!
  let calls = 0
  return {
    workspace,
    /** Asks its settings route, giving the status and body. */
    settings: async (method: 'GET' | 'PUT' | 'DELETE', body?: object) => {
      const response = await api.request(
        `/plugins/email/familiars/${id}/mailbox`,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        },
      )
      const text = await response.text()
      return {
        status: response.status,
        body: text ? JSON.parse(text) : undefined,
      }
    },
    /** What the Familiar is given for a call to one of its tools. */
    tool: async (name: string, args: JsonObject = {}) => {
      let result = ''
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall(name, args), {
          stopReason: 'toolUse',
        }),
        ({ messages }: Context) => {
          result = messages
            .filter((message) => message.role === 'toolResult')
            .at(-1)!
            .content.map((block) => ('text' in block ? block.text : ''))
            .join('')
          return fauxAssistantMessage('Done.')
        },
      ])
      await replyTo(
        room,
        await room.post({
          author: owner,
          text: 'Check your email',
          requestId: String(++calls),
        }),
      )
      return result
    },
  }
}
