import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { createHome, HOME_SOURCE } from '../monitors-eval/home.ts'
import { HOME_PAGE } from './page.ts'

type HomeOptions = {
  /** Where entity states are saved, so they survive restarts. */
  file: string
  port: number
  /** The sandbox daemon, for its webhook sources. */
  daemon: string
}

/**
 * The sandbox's mock home: the monitors eval's, served as an HTTP MCP
 * connection at `/mcp` for looking things up and acting, with a page at `/`
 * for changing it by hand. This process is the one owner of its states: the
 * Familiars' tools and the page both change them here, and only here saves
 * them and sends each change to the home's webhook source.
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
  let written = JSON.stringify(saved)
  // Offline, every MCP request fails and no change is sent.
  let online = true

  const sources = async () => {
    const response = await fetch(`${daemon}/api/sources`)
    return response.ok
      ? ((await response.json()) as { name: string; token: string }[])
      : []
  }
  const push = (token: string, body: string) =>
    fetch(`${daemon}/api/webhooks/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })

  // One at a time, each with the states as they are when it goes, so the
  // last to arrive is always the latest.
  let sending = Promise.resolve()
  /** Sends every state to the home's webhook source, if online. */
  const send = () => {
    sending = sending
      .then(async () => {
        const source = (await sources()).find(
          ({ name }) => name === HOME_SOURCE,
        )
        if (online && source) {
          await push(source.token, JSON.stringify(home.states()))
        }
      })
      .catch((error: unknown) =>
        console.error('The home could not send its states:', error),
      )
    return sending
  }

  /** Saves the states and sends them, if any changed. */
  const changed = () => {
    const states = Object.fromEntries(
      home.entities.map(({ entity_id, state }) => [entity_id, state]),
    )
    const content = JSON.stringify(states)
    if (content !== written) {
      writeFileSync(`${file}.tmp`, content)
      renameSync(`${file}.tmp`, file)
      written = content
      void send()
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
      // The home sends its own states; the page pushes to the others.
      const others = (await sources().catch(() => [])).filter(
        ({ name }) => name !== HOME_SOURCE,
      )
      return c.json({ online, entities: home.entities, sources: others })
    })
    .post('/online', async (c) => {
      online = Boolean((await c.req.json<{ online?: unknown }>()).online)
      void send()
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
    .post('/push/:token', async (c) => {
      const response = await push(c.req.param('token'), await c.req.text())
      return new Response(response.body, { status: response.status })
    })

  serve({ fetch: app.fetch, hostname: '0.0.0.0', port })
  return { send }
}
