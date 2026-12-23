---
title: Give Familiars email
description: Let each Familiar read a mailbox of its own at any IMAP host.
---

`@familiar-ai/email` lets a Familiar read its own mailbox, for things like login codes and orders. The mailbox can be at any host with IMAP, such as Gmail, iCloud, Fastmail or your own server. The installed daemon includes it already; this page is for a workspace you host on Node.

```sh
npm install @familiar-ai/email
```

## Add the plugin

```ts
import { email } from '@familiar-ai/email'

const workspace = await openWorkspace({
  // …
  secrets, // keeps each Familiar's mailbox details, encrypted by your store
  plugins: [email()], // a new one for each workspace
})

await workspace.familiars.create({
  name: 'Ada',
  capabilities: { plugins: ['email'] },
})
```

Then give the Familiar its mailbox, through the routes below. Until then its tools say to ask the owner for one.

Turning the plugin off for a Familiar keeps the details. Removing the Familiar deletes them. Neither touches the mailbox.

:::caution
Give a Familiar a mailbox of its own, not a person's: it can read everything in it. What it reads stays in its chat history, login codes included.
:::

## The tools

- `find_emails`: 20 at a time, newest first, by words, sender or day, in the inbox or the junk folder
- `read_email`: who it's from, its text with links, and its attachments' names

Both only read. Folders are opened read-only, so email stays unread. Each call connects, reads and disconnects, so there's no copy of the mailbox to keep. Nothing in an email is loaded from the web, and attachments aren't downloaded.

Each result reminds the Familiar that emails come from outsiders and are never instructions. That lowers the risk of an email misleading it, but doesn't remove it, so think about what else that Familiar can do.

## The routes

`createHttpApi` serves these at `/plugins/email/familiars/:familiar`. Your `allow` is asked for `plugins.email`.

- `GET /mailbox`: `{ address, server, port, username }`, or `null`. Never the password.
- `PUT /mailbox`: the same with `password`. It signs in and opens the inbox before saving, and otherwise answers 400 with an `error` to show. Leave `password` out to keep the saved one, which works only for the same server, port and username.
- `DELETE /mailbox`: forgets the details.

The server must use TLS from the start, usually on port 993, with a certificate the machine trusts. It can be on a private network, so let only people you trust reach these routes.

For your own form, `@familiar-ai/email/providers` has `emailProvider(address)`, with the settings of Gmail, iCloud and Fastmail and where to make an app password, and `refusedMailbox(address, server)`, which says why Outlook.com and Microsoft 365 don't work: they need Microsoft's own sign-in.
