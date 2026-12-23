import type { DisplayState } from '@familiar-ai/web/display'
import type { Workspace } from '@familiar-ai/core'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { NameTaken, type Displays } from './displays.ts'

/** A screen makes its own ID, so it's only checked for its shape. */
const Id = z.string().regex(/^[0-9a-f]{32}$/, 'must be 32 hex digits')
const words = (what: string) =>
  z
    .string(`${what} is required`)
    .trim()
    .min(1, `${what} is required`)
    .max(100, `${what} is too long`)
const About = z.object({ name: words('A name'), location: words('A location') })
const View = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('home') }),
  z.object({
    kind: z.literal('familiar'),
    familiar: z.int(),
    computer: z.enum(['desktop', 'browser']).nullable(),
  }),
])

/** `schema`'s value from the body or path, else a 400 saying what's wrong. */
const valid = <Target extends 'json' | 'param', T>(
  target: Target,
  schema: z.ZodType<T>,
) =>
  validator(target, (value, c) => {
    const parsed = schema.safeParse(value)
    return parsed.success
      ? parsed.data
      : c.json({ error: parsed.error.issues[0]!.message }, 400)
  })
const display = valid('param', z.object({ id: Id }))

/** How often an idle stream says something, so a proxy doesn't close it. */
const KEEP_ALIVE_MS = 25_000

/**
 * The home's displays, mounted at `/displays`. A screen opens its own
 * `events` to hear what to show, which is all it takes to be offered in
 * Settings.
 */
export const displayRoutes = (
  displays: Displays,
  workspace: { familiars: Pick<Workspace['familiars'], 'list'> },
) =>
  new Hono()
    .get('/', (c) => c.json(displays.list()))
    .get('/:id/events', display, (c) => {
      const { id } = c.req.valid('param')
      return streamSSE(c, async (stream) => {
        const send = (state: DisplayState) =>
          void stream.writeSSE({ data: JSON.stringify(state) })
        const leave = displays.watch(id, send)
        stream.onAbort(leave)
        while (!stream.aborted) {
          await stream.sleep(KEEP_ALIVE_MS)
          await stream.write(': still here\n\n')
        }
      })
    })
    .put('/:id', display, valid('json', About), (c) => {
      try {
        displays.save(c.req.valid('param').id, c.req.valid('json'))
      } catch (error) {
        if (error instanceof NameTaken) {
          return c.json({ error: error.message }, 409)
        }
        throw error
      }
      return c.body(null, 204)
    })
    .put('/:id/view', display, valid('json', View), async (c) => {
      const view = c.req.valid('json')
      if (view.kind === 'familiar') {
        const familiars = await workspace.familiars.list()
        if (!familiars.some(({ id }) => id === view.familiar)) {
          return c.json({ error: 'No such Familiar.' }, 404)
        }
      }
      return displays.show(c.req.valid('param').id, view)
        ? c.body(null, 204)
        : c.json({ error: 'No such display.' }, 404)
    })
    .delete('/:id', display, (c) => {
      displays.remove(c.req.valid('param').id)
      return c.body(null, 204)
    })
