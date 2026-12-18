import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { validator } from 'hono/validator'
import { can, type AccessEnv } from '../access.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { WEBHOOK_LIMITS, type WebhookMessage } from './webhooks.ts'
import {
  MonitorError,
  PROACTIVITY,
  WebhookError,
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
    if (error instanceof WebhookError || error instanceof MonitorError) {
      return c.json({ error: error.message }, status)
    }
    throw error
  }
}

/** The workspace's webhooks, mounted at `/monitors/webhooks`. */
export const webhookRoutes = ({ webhooks }: WorkspaceMonitorsApi) =>
  new Hono<AccessEnv>()
    .get('/', can('webhooks.list'), async (c) =>
      c.json(await webhooks.list(), 200),
    )
    .post(
      '/',
      can('webhooks.add'),
      validator('json', (body, c) =>
        typeof body?.name === 'string'
          ? { name: body.name as string }
          : c.json({ error: 'name is text' }, 400),
      ),
      (c) =>
        refused(c, 400, async () =>
          c.json(await webhooks.add(c.req.valid('json')), 200),
        ),
    )
    .get('/:id/values', can('webhooks.values'), (c) =>
      refused(c, 404, async () =>
        c.json(await webhooks.values(c.req.param('id')), 200),
      ),
    )
    .delete('/:id', can('webhooks.remove'), (c) =>
      refused(c, 404, async () => {
        await webhooks.remove(c.req.param('id'))
        return c.body(null, 204)
      }),
    )

/**
 * Which webhooks a Familiar uses, mounted at `/familiars/:familiar/webhooks`:
 * one switch at a time, so two people's changes never undo each other.
 */
export const webhookUseRoutes = (
  monitors: WorkspaceMonitorsApi,
  familiarOf: (c: Context) => FamiliarId,
) =>
  new Hono<AccessEnv>().put(
    '/:id',
    can('webhooks.use'),
    validator('json', (body, c) =>
      typeof body?.on === 'boolean'
        ? { on: body.on as boolean }
        : c.json({ error: 'on is true or false' }, 400),
    ),
    (c) =>
      refused(c, 404, async () => {
        await monitors.webhooks.use(
          c.req.param('id'),
          familiarOf(c),
          c.req.valid('json').on,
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

/**
 * A body as a message: a CloudEvent's `data` and `subject` when it's sent as
 * one (`application/cloudevents+json`), else the JSON as sent. Undefined for
 * a body that is neither.
 */
function messageOf(
  type: string | undefined,
  body: unknown,
): Omit<WebhookMessage, 'kind'> | undefined {
  if (!type?.startsWith('application/cloudevents+json')) {
    return body === undefined
      ? undefined
      : { value: body as WebhookMessage['value'] }
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined
  }
  const { data = null, subject } = body as {
    data?: WebhookMessage['value']
    subject?: unknown
  }
  if (subject === undefined) {
    return { value: data }
  }
  return typeof subject === 'string' &&
    subject &&
    subject.length <= WEBHOOK_LIMITS.subject
    ? { value: data, subject }
    : undefined
}

/**
 * Where other apps send a webhook messages: `POST /:token` when something
 * happened, `PUT /:token` to say what a value is now. The token is the only
 * check, so hosts mount this outside their authentication, as a sender has
 * no session. 204 once stored and evaluated, 404 for a token no webhook has.
 */
export const receiveRoutes = (monitors: WorkspaceMonitorsApi) =>
  new Hono().on(
    ['POST', 'PUT'],
    '/:token',
    bodyLimit({ maxSize: WEBHOOK_LIMITS.body }),
    async (c) => {
      const message = messageOf(
        c.req.header('content-type'),
        await c.req.json<unknown>().catch(() => undefined),
      )
      if (!message) {
        return c.json(
          {
            error: `Send JSON, or a CloudEvent whose subject is at most ${WEBHOOK_LIMITS.subject} characters.`,
          },
          400,
        )
      }
      const received = await monitors.receive(c.req.param('token'), {
        ...message,
        kind: c.req.method === 'POST' ? 'event' : 'value',
      })
      switch (received) {
        case 'stored':
          return c.body(null, 204)
        case 'unknown':
          return c.json({ error: 'No such webhook.' }, 404)
        case 'full':
          return c.json(
            {
              error: `This webhook already has ${WEBHOOK_LIMITS.subjects} subjects, the most it keeps.`,
            },
            422,
          )
      }
    },
  )
