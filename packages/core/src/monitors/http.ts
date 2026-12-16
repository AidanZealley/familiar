import type { JsonValue } from '@earendil-works/chord/json'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { validator } from 'hono/validator'
import { can, type AccessEnv } from '../access.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import {
  MonitorError,
  PROACTIVITY,
  SourceError,
  type Proactivity,
  type MonitorsApi,
  type WorkspaceMonitorsApi,
} from './index.ts'

/** Answers `run`'s, or `status` with its message for a rule's refusal. */
async function refused(
  c: Context,
  status: 400 | 404,
  run: () => Promise<Response>,
) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SourceError || error instanceof MonitorError) {
      return c.json({ error: error.message }, status)
    }
    throw error
  }
}

const familiarIds = (value: unknown) =>
  Array.isArray(value) && value.every(Number.isSafeInteger)
    ? (value as FamiliarId[])
    : undefined

/** The workspace's webhook sources, mounted at `/sources`. */
export const sourceRoutes = (monitors: WorkspaceMonitorsApi) =>
  new Hono<AccessEnv>()
    .get('/', can('sources.list'), async (c) =>
      c.json(await monitors.sources.list(), 200),
    )
    .post(
      '/',
      can('sources.add'),
      validator('json', (body, c) => {
        const familiars = familiarIds(body?.familiars ?? [])
        return typeof body?.name === 'string' && familiars
          ? { name: body.name as string, familiars }
          : c.json({ error: 'name is text; familiars a list of IDs' }, 400)
      }),
      (c) =>
        refused(c, 400, async () =>
          c.json(await monitors.sources.add(c.req.valid('json')), 200),
        ),
    )
    .delete('/:id', can('sources.remove'), (c) =>
      refused(c, 404, async () => {
        await monitors.sources.remove(c.req.param('id'))
        return c.body(null, 204)
      }),
    )
    .put(
      '/:id/familiars',
      can('sources.grant'),
      validator('json', (body, c) => {
        const familiars = familiarIds(body)
        return familiars
          ? { familiars }
          : c.json({ error: 'a list of Familiar IDs' }, 400)
      }),
      (c) =>
        refused(c, 404, async () => {
          await monitors.sources.grant(
            c.req.param('id'),
            c.req.valid('json').familiars,
          )
          return c.body(null, 204)
        }),
    )

/** A Familiar's monitors, mounted at `/familiars/:familiar/monitors`. */
export const monitorRoutes = (monitorsOf: (c: Context) => MonitorsApi) =>
  new Hono<AccessEnv>()
    .get('/', can('monitors.list'), async (c) =>
      c.json(await monitorsOf(c).list(), 200),
    )
    .delete('/:id', can('monitors.remove'), (c) =>
      refused(c, 404, async () => {
        await monitorsOf(c).remove(c.req.param('id'))
        return c.body(null, 204)
      }),
    )
    .post('/:id/see-less', can('monitors.seeLess'), (c) =>
      refused(c, 404, async () =>
        c.json(await monitorsOf(c).seeLess(c.req.param('id')), 200),
      ),
    )
    .put(
      '/:id/proactivity',
      can('monitors.setProactivity'),
      validator('json', (body, c) =>
        PROACTIVITY.includes(body?.proactivity)
          ? { proactivity: body.proactivity as Proactivity }
          : c.json({ error: `one of ${PROACTIVITY.join(', ')}` }, 400),
      ),
      (c) =>
        refused(c, 404, async () => {
          await monitorsOf(c).setProactivity(
            c.req.param('id'),
            c.req.valid('json').proactivity,
          )
          return c.body(null, 204)
        }),
    )

/** The most a webhook's body may be: a value, not a document. */
export const WEBHOOK_BODY_LIMIT = 64 * 1024

/**
 * A webhook body's value: a CloudEvent's `data` when it's sent as one
 * (`application/cloudevents+json`), else the JSON as sent. Undefined for
 * a body that is neither.
 */
function valueOf(c: Context, body: unknown): JsonValue | undefined {
  if (body === undefined) {
    return undefined
  }
  if (
    !c.req.header('content-type')?.startsWith('application/cloudevents+json')
  ) {
    return body as JsonValue
  }
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? ((body as { data?: JsonValue }).data ?? null)
    : undefined
}

/**
 * Where sources push values: `POST /:token` with CloudEvents or plain
 * JSON. The token is the only check, so hosts mount this outside their
 * authentication, as a webhook's sender has no session. 204 once stored
 * and evaluated, 404 for a token no source has.
 */
export const webhookRoutes = (monitors: WorkspaceMonitorsApi) =>
  new Hono().post(
    '/:token',
    bodyLimit({ maxSize: WEBHOOK_BODY_LIMIT }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const value = valueOf(c, body)
      if (value === undefined) {
        return c.json({ error: 'send JSON or a CloudEvent' }, 400)
      }
      return (await monitors.push(c.req.param('token'), value))
        ? c.body(null, 204)
        : c.json({ error: 'No such source.' }, 404)
    },
  )
