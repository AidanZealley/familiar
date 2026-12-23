import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { can, type AccessEnv } from '../access.ts'
import { ConnectionError } from '../connections/index.ts'
import {
  ConfirmMonitorRemoval,
  McpConfigError,
  parseMode,
  parseServer,
  parseTransport,
} from './servers.ts'
import type { McpApi } from './servers.ts'

/**
 * The owner's MCP servers, mounted at `/mcp`. A malformed configuration
 * answers 400 and a missing server 404.
 */
export const mcpRoutes = (mcp: McpApi) =>
  new Hono<AccessEnv>()
    .onError((error, c) => {
      if (error instanceof McpConfigError) {
        return c.json({ error: error.message }, 400)
      }
      if (error instanceof ConnectionError) {
        return c.json({ error: error.message }, 404)
      }
      throw error
    })
    .post(
      '/',
      can('mcp.add'),
      validator('json', (body, c) => {
        try {
          return parseServer(body)
        } catch (error) {
          return c.json({ error: (error as Error).message }, 400)
        }
      }),
      async (c) => {
        await mcp.add(c.req.valid('json'))
        return c.body(null, 201)
      },
    )
    .patch(
      '/:name',
      can('mcp.setMode'),
      validator('json', (body, c) => {
        try {
          return {
            mode: parseMode((body as { mode?: unknown } | null)?.mode),
          }
        } catch (error) {
          return c.json({ error: (error as Error).message }, 400)
        }
      }),
      async (c) => {
        await mcp.setMode(c.req.param('name'), c.req.valid('json').mode)
        return c.body(null, 204)
      },
    )
    .put(
      '/:name/transport',
      can('mcp.setTransport'),
      validator('json', (body, c) => {
        try {
          return parseTransport(body)
        } catch (error) {
          return c.json({ error: (error as Error).message }, 400)
        }
      }),
      async (c) => {
        await mcp.setTransport(c.req.param('name'), c.req.valid('json'))
        return c.body(null, 204)
      },
    )
    .patch(
      '/:name/live-updates',
      can('mcp.setListenForUpdates'),
      validator('json', (body, c) => {
        const { enabled, confirmed = 0 } = (body ?? {}) as {
          enabled?: unknown
          confirmed?: unknown
        }
        if (
          typeof enabled !== 'boolean' ||
          typeof confirmed !== 'number' ||
          !Number.isSafeInteger(confirmed) ||
          confirmed < 0
        ) {
          return c.json(
            {
              error:
                'Choose whether to listen for live updates and how many monitors to remove.',
            },
            400,
          )
        }
        return { enabled, confirmed }
      }),
      async (c) => {
        const { enabled, confirmed } = c.req.valid('json')
        try {
          await mcp.setListenForUpdates(c.req.param('name'), enabled, confirmed)
        } catch (error) {
          if (error instanceof ConfirmMonitorRemoval) {
            return c.json({ count: error.count }, 409)
          }
          throw error
        }
        return c.body(null, 204)
      },
    )
    .get('/:name/monitor-count', can('mcp.remove'), (c) =>
      c.json({ count: mcp.monitorCount(c.req.param('name')) }, 200),
    )
    .delete('/:name', can('mcp.remove'), async (c) => {
      await mcp.remove(c.req.param('name'))
      return c.body(null, 204)
    })
    .post('/:name/reconnect', can('mcp.reconnect'), async (c) => {
      await mcp.reconnect(c.req.param('name'))
      return c.body(null, 202)
    })
