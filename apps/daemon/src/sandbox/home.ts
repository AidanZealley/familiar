import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { createHome } from '../monitors-eval/home.ts'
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
 * connection at `/mcp`, with a page at `/` for changing it by hand. This
 * process is the one owner of its states: the Familiars' tools and the
 * page both change them here, and only here saves them.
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
  const save = () => {
    const states = Object.fromEntries(
      home.entities.map(({ entity_id, state }) => [entity_id, state]),
    )
    const content = JSON.stringify(states)
    if (content !== written) {
      writeFileSync(`${file}.tmp`, content)
      renameSync(`${file}.tmp`, file)
      written = content
    }
  }
  // Offline, every MCP request fails, so monitors' polls find no data.
  let online = true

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
      save()
      return response
    })
    .get('/', (c) => c.html(HOME_PAGE))
    .get('/state', async (c) => {
      const sources = await fetch(`${daemon}/api/sources`)
        .then((response) => (response.ok ? response.json() : []))
        .catch(() => [])
      return c.json({ online, entities: home.entities, sources })
    })
    .post('/online', async (c) => {
      online = Boolean((await c.req.json<{ online?: unknown }>()).online)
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
      save()
      return c.body(null, 204)
    })
    // Forwarded, so the page needs no route to the daemon of its own.
    .post('/push/:token', async (c) => {
      const response = await fetch(
        `${daemon}/api/webhooks/${encodeURIComponent(c.req.param('token'))}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: await c.req.text(),
        },
      )
      return new Response(response.body, { status: response.status })
    })

  return serve({ fetch: app.fetch, hostname: '0.0.0.0', port })
}
