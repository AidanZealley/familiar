// A mail server in memory, so the demo's Familiars can read made-up email
// through the real plugin. It lasts until the demo stops.
import { readFileSync } from 'node:fs'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import imapkit from 'imapkit'

const { PORT } = process.env

/** What to save in a Familiar's Email settings to give it the demo's mailbox. */
export const demoMailbox = {
  address: 'familiar@example.test',
  password: 'demo',
  server: 'localhost',
  // After the web app's and the daemon's.
  port: PORT ? Number(PORT) + 2 : 4320,
}

const email = (from: string, subject: string, type: string, body: string) =>
  [
    `From: ${from}`,
    `To: ${demoMailbox.address}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    `Content-Type: ${type}; charset=utf-8`,
    '',
    body,
  ].join('\r\n')

const MINUTE = 60_000

/** Starts it, and has this process trust its certificate, which is only for localhost. */
export async function serveDemoMailbox() {
  const certificate = readFileSync(
    new URL('./cert/server.crt', import.meta.resolve('imapkit/package.json')),
    'utf8',
  )
  setDefaultCACertificates([...getCACertificates('default'), certificate])
  const server = imapkit({
    secureConnection: true,
    plugins: ['SPECIAL-USE'],
    users: { [demoMailbox.address]: { password: demoMailbox.password } },
    storage: {
      INBOX: {},
      '': { folders: { Junk: { 'special-use': '\\Junk' } } },
    },
  })
  const deliver = (folder: string, minutesAgo: number, raw: string) =>
    server.control.addMessage(folder, {
      raw,
      internaldate: new Date(Date.now() - minutesAgo * MINUTE),
    })
  deliver(
    'INBOX',
    26 * 60,
    email(
      'Allotment Society <hello@allotment.example>',
      'Seed swap on Saturday',
      'text/plain',
      'The seed swap is at 10am on Saturday, in the hut. Bring labelled envelopes.',
    ),
  )
  deliver(
    'INBOX',
    3,
    email(
      'Fern & Trowel <orders@fernandtrowel.example>',
      'Your order is on its way',
      'text/html',
      '<table><tr><td>Copper trowel</td><td>£18.00</td></tr><tr><td>Twine, 100 m</td><td>£4.50</td></tr></table><p>It arrives <b>tomorrow</b>. <a href="https://fernandtrowel.example/orders/2041">Track it</a>.</p>',
    ),
  )
  deliver(
    'Junk',
    1,
    email(
      'Fern & Trowel <accounts@fernandtrowel.example>',
      'Your login code',
      'text/plain',
      'Your code is 481 516.',
    ),
  )
  await server.start(demoMailbox.port, '127.0.0.1')
}
