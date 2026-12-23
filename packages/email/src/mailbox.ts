import type {
  FamiliarId,
  FamiliarSecrets,
  PluginContext,
  PluginEnv,
} from '@familiar-ai/core'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { MailboxError, openFolder, visit } from './connect.ts'
import { refusedMailbox } from './providers.ts'

const details = z.strictObject({
  address: z.email(),
  server: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.:-]+$/),
  port: z.int().min(1).max(65535),
  username: z.string().trim().min(1),
})
const change = details.extend({ password: z.string().min(1).optional() })

/** A Familiar's mailbox as its routes show it, never with its password. */
export type MailboxDetails = z.output<typeof details>
export type Mailbox = MailboxDetails & { password: string }

/** Its secret's name: each Familiar's mailbox is one encrypted JSON value. */
export const MAILBOX = 'mailbox'

/** An error the way Familiar's API sends them, for a form to show. */
const refusal = (status: 400 | 503, error: string) =>
  new HTTPException(status, { res: Response.json({ error }, { status }) })

/**
 * Each Familiar's mailbox, as one secret that only these routes write. A
 * change is tried first and saved whole, exactly as it was tried, so two at
 * once can't mix: the last to finish wins. A saved password goes only to
 * the server, port and username it was saved with.
 */
export function mailboxes() {
  /** The one workspace these are for, while it's open. */
  let opened: PluginContext | undefined

  /**
   * `familiar`'s secrets. A request keeps the ones it began with, so one
   * still running when its workspace closes can't save anywhere else.
   */
  const secretsOf = (familiar: FamiliarId) => {
    const secrets = opened?.secretsFor?.(familiar)
    if (!secrets) {
      throw refusal(503, "This host keeps no secrets, so it can't use email.")
    }
    return secrets
  }
  const read = async (secrets: FamiliarSecrets) => {
    const saved = await secrets.get(MAILBOX)
    return saved ? (JSON.parse(saved) as Mailbox) : undefined
  }

  return {
    /** Refuses a second workspace, whose Familiars' IDs would mean this one's. */
    open: (context: PluginContext) => {
      if (opened) {
        throw new Error('Give each workspace its own email().')
      }
      opened = context
      return () => {
        opened = undefined
      }
    },
    /** `familiar`'s mailbox, if it has one. */
    read: async (familiar: FamiliarId) =>
      opened?.secretsFor && read(secretsOf(familiar)),
    routes: new Hono<PluginEnv>()
      .get('/', async (c) => {
        const saved = await read(secretsOf(c.get('familiar')))
        return c.json(saved ? details.strip().parse(saved) : null)
      })
      .put('/', async (c) => {
        const secrets = secretsOf(c.get('familiar'))
        const parsed = change.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
          throw refusal(400, 'Invalid mailbox')
        }
        const { password: given, ...wanted } = parsed.data
        const refused = refusedMailbox(wanted.address, wanted.server)
        if (refused) {
          throw refusal(400, refused)
        }
        const saved = await read(secrets)
        const password =
          given ??
          (saved?.server === wanted.server &&
          saved.port === wanted.port &&
          saved.username === wanted.username
            ? saved.password
            : undefined)
        if (!password) {
          throw refusal(
            400,
            'Enter the password: this is a new server or username.',
          )
        }
        const mailbox: Mailbox = { ...wanted, password }
        try {
          await visit(mailbox, c.req.raw.signal, (client) =>
            openFolder(client, 'INBOX'),
          )
        } catch (error) {
          throw error instanceof MailboxError
            ? refusal(400, error.message)
            : error
        }
        await secrets.update(MAILBOX, () => JSON.stringify(mailbox))
        return c.body(null, 204)
      })
      .delete('/', async (c) => {
        await secretsOf(c.get('familiar')).update(MAILBOX, () => undefined)
        return c.body(null, 204)
      }),
  }
}

export type Mailboxes = ReturnType<typeof mailboxes>
