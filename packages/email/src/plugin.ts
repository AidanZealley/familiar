import { definePlugin, type PluginEnv } from '@familiar-ai/core'
import { Hono } from 'hono'
import { MAILBOX, mailboxes } from './mailbox.ts'
import { emailTools } from './tools.ts'

/**
 * Email for Familiars: one with this plugin turned on can read its own
 * mailbox, at any IMAP host, and change nothing in it. Each call connects,
 * reads and disconnects, so Familiar keeps no mail beyond what a Familiar
 * read in its chat. On the plugin's routes, `/mailbox` is a Familiar's
 * mailbox: `GET` it without its password, `PUT` one, which is tried first,
 * or `DELETE` it. Turning the plugin off keeps the details; removing the
 * Familiar deletes them.
 */
export function email() {
  const saved = mailboxes()
  return definePlugin({
    name: 'email',
    title: 'Email',
    tools: emailTools(saved),
    familiarSecrets: [MAILBOX],
    open: saved.open,
    routes: new Hono<PluginEnv>().route('/mailbox', saved.routes),
  })
}
