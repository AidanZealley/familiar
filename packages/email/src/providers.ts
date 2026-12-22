/** A mail host's own settings, or why its mail can't be read. */
export type EmailProvider = {
  name: string
  server: string
  port: number
  /** What it signs in with, from the address. */
  username(address: string): string
  /** Where its owner makes an app password, which it needs in place of theirs. */
  appPasswordUrl: string
}

const whole = (address: string) => address

const gmail: EmailProvider = {
  name: 'Gmail',
  server: 'imap.gmail.com',
  port: 993,
  username: whole,
  appPasswordUrl: 'https://myaccount.google.com/apppasswords',
}
const icloud: EmailProvider = {
  name: 'iCloud',
  server: 'imap.mail.me.com',
  port: 993,
  // Apple's servers take the part before the @.
  username: (address) => address.slice(0, address.lastIndexOf('@')),
  appPasswordUrl: 'https://account.apple.com',
}
const fastmail: EmailProvider = {
  name: 'Fastmail',
  server: 'imap.fastmail.com',
  port: 993,
  username: whole,
  appPasswordUrl: 'https://app.fastmail.com/settings/security',
}

const providers = new Map([
  ['gmail.com', gmail],
  ['googlemail.com', gmail],
  ['icloud.com', icloud],
  ['me.com', icloud],
  ['mac.com', icloud],
  ['fastmail.com', fastmail],
  ['fastmail.fm', fastmail],
])

const domainOf = (address: string) =>
  address
    .slice(address.lastIndexOf('@') + 1)
    .trim()
    .toLowerCase()

/** The provider `address` belongs to, when its settings are known. */
export const emailProvider = (address: string) =>
  providers.get(domainOf(address))

const MICROSOFT_ADDRESS =
  /^((outlook|hotmail)\.[a-z.]+|live\.(com|co\.uk)|msn\.com)$/
const MICROSOFT_SERVER = /(^|\.)(outlook\.com|office365\.com)$/

/** Why a mailbox can't be used, before trying it, or undefined if it might. */
export const refusedMailbox = (address: string, server = '') =>
  MICROSOFT_ADDRESS.test(domainOf(address)) ||
  MICROSOFT_SERVER.test(server.trim().toLowerCase())
    ? "Outlook.com and Microsoft 365 mailboxes don't work here: Microsoft only lets apps in through its own sign-in, not a password."
    : undefined
