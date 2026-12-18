import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { createHome, HOME_WEBHOOK } from '../monitors-eval/home.ts'
import { HOME_PAGE } from './page.ts'
import { PLAY_WEBHOOKS } from './sandbox.ts'

type HomeOptions = {
  /** Where entity states are saved, so they survive restarts. */
  file: string
  port: number
  /** The sandbox daemon, for its webhooks. */
  daemon: string
}

/**
 * The sandbox's mock home: the monitors eval's, served as an HTTP MCP
 * connection at `/mcp` for looking things up and acting, with a page at `/`
 * for changing it by hand. This process is the one owner of its states: the
 * Familiars' tools and the page both change them here, and only here saves
 * them and sends each change to the home's webhook.
 */
export function serveHome({ file, port, daemon }: HomeOptions) {
  const home = createHome()
  const known = new Set(home.entities.map(({ entity_id }) => entity_id))
  const saved: Record<string, string> = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {}
  for (const [id, state] of Object.entries(saved)) {
    if (known.has(id)) {
      home.set(id, state)
    }
  }
  const statesNow = () =>
    Object.fromEntries(
      home.entities.map(({ entity_id, state }) => [entity_id, state]),
    )
  /** The states last saved and sent. */
  let written = statesNow()
  // Offline, every MCP request fails and no change is sent.
  let online = true

  const webhooks = async () => {
    const response = await fetch(`${daemon}/api/monitors/webhooks`)
    return response.ok
      ? ((await response.json()) as { name: string; token: string }[])
      : []
  }
  const deliver = (
    token: string,
    method: string,
    body: string,
    type = 'application/json',
  ) =>
    fetch(`${daemon}/api/webhooks/${encodeURIComponent(token)}`, {
      method,
      headers: { 'Content-Type': type },
      body,
    })

  // One at a time and in order, so the last to arrive is the latest.
  let sending = Promise.resolve()
  /**
   * Sends `entities`' states as they are now to the home's webhook, if
   * online: POST for changes, PUT to catch up without firing events.
   */
  const send = (method: 'POST' | 'PUT', entities: readonly string[]) => {
    const messages = entities.map(home.message)
    sending = sending
      .then(async () => {
        const webhook = (await webhooks()).find(
          ({ name }) => name === HOME_WEBHOOK,
        )
        if (!online || !webhook) {
          return
        }
        for (const { subject, value } of messages) {
          const event = {
            specversion: '1.0',
            id: crypto.randomUUID(),
            source: 'sandbox-home',
            type: 'state',
            subject,
            data: value,
          }
          await deliver(
            webhook.token,
            method,
            JSON.stringify(event),
            'application/cloudevents+json',
          )
        }
      })
      .catch((error: unknown) =>
        console.error('The home could not send its states:', error),
      )
    return sending
  }
  /** Sends every state, as after a restart. */
  const catchUp = () => send('PUT', [...known])

  /** Saves the states and sends those that changed, if any did. */
  const changed = () => {
    const states = statesNow()
    const entities = Object.keys(states).filter(
      (id) => states[id] !== written[id],
    )
    if (entities.length) {
      writeFileSync(`${file}.tmp`, JSON.stringify(states))
      renameSync(`${file}.tmp`, file)
      written = states
      void send('POST', entities)
    }
  }

  const app = new Hono()
    .all('/mcp', async (c) => {
      if (!online) {
        return c.text('The home is offline.', 503)
      }
      // Stateless, so the daemon's connection survives the home restarting.
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      })
      await home.server().connect(transport)
      const response = await transport.handleRequest(c.req.raw)
      changed()
      return response
    })
    .get('/', (c) => c.html(HOME_PAGE))
    .get('/state', async (c) => {
      // The home sends its own states; the page sends to the others.
      const others = (await webhooks().catch(() => [])).filter(
        ({ name }) => name !== HOME_WEBHOOK,
      )
      return c.json({
        online,
        entities: home.entities,
        webhooks: others.map(({ name, token }) => ({
          name,
          token,
          messages: PLAY_WEBHOOKS[name] ?? {},
        })),
      })
    })
    .post('/online', async (c) => {
      online = Boolean((await c.req.json<{ online?: unknown }>()).online)
      void catchUp()
      return c.body(null, 204)
    })
    .post('/entities', async (c) => {
      const { entity_id, state } = await c.req.json<{
        entity_id?: unknown
        state?: unknown
      }>()
      if (
        typeof entity_id !== 'string' ||
        !known.has(entity_id) ||
        typeof state !== 'string'
      ) {
        return c.json({ error: 'No such entity, or no state.' }, 400)
      }
      home.set(entity_id, state)
      changed()
      return c.body(null, 204)
    })
    // Forwarded, so the page needs no route to the daemon of its own.
    .post('/send/:token', async (c) => {
      const response = await deliver(
        c.req.param('token'),
        'POST',
        await c.req.text(),
      )
      return new Response(response.body, { status: response.status })
    })

  serve({ fetch: app.fetch, hostname: '0.0.0.0', port })
  return { catchUp }
}
