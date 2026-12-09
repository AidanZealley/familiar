import type { EntryId } from '@earendil-works/pi-durable'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { can, type AccessEnv } from '../access.ts'
import { checkDays, REQUEST_PAGE, type UsageApi } from './index.ts'

/**
 * What Familiars' model calls cost, mounted at `/usage`: a window's
 * summary, and every call, newest first, a page at a time.
 */
export const usageRoutes = (usage: UsageApi) =>
  new Hono<AccessEnv>()
    .get(
      '/summary',
      can('usage.summary'),
      validator('query', (query, c) => {
        const days = Number(query.days)
        if (!checkDays(days)) {
          return c.json({ error: 'days must be from 1 to 366' }, 400)
        }
        return { days }
      }),
      async (c) => c.json(await usage.summary(c.req.valid('query').days), 200),
    )
    .get(
      '/requests',
      can('usage.requests'),
      validator('query', (query, c) => {
        const before =
          query.before === undefined ? undefined : Number(query.before)
        const limit =
          query.limit === undefined ? REQUEST_PAGE.default : Number(query.limit)
        if (
          (before !== undefined && !Number.isSafeInteger(before)) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > REQUEST_PAGE.max
        ) {
          return c.json(
            {
              error: `before must be an entry ID, limit 1 to ${REQUEST_PAGE.max}`,
            },
            400,
          )
        }
        const parsed: { before?: EntryId; limit?: number } = {
          ...(before !== undefined && { before: before as EntryId }),
          limit,
        }
        return parsed
      }),
      async (c) => c.json(await usage.requests(c.req.valid('query')), 200),
    )
