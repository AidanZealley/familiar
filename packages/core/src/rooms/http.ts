import type { EntryId } from '@earendil-works/pi-durable'
import { Hono, type Context, type TypedResponse } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { validator } from 'hono/validator'
import { can, type AccessEnv } from '../access.ts'
import type { JsonObject } from '@earendil-works/pi-durable'
import { MESSAGE_LIMITS, MessageError } from '../conversation/message.ts'
import type { LiveApi, LiveRequest, LiveSource } from '../live/index.ts'
import type { ToolRead, ToolRun, ToolRunsApi } from '../tool-runs/index.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { streamEvents } from '../http/events.ts'
import { found } from '../http/found.ts'
import { download } from '../files/download.ts'
import type { FilesApi } from '../files/index.ts'
import { FileError, type FileErrorCode } from '../files/types.ts'
import type { ImagesApi } from '../images/index.ts'
import { ImageError, type ImageErrorCode } from '../images/types.ts'
import type { Mention, RunOrigin } from './log.ts'
import {
  RoomError,
  type RoomChange,
  type RoomId,
  type RoomSetup,
} from './rooms.ts'
import type { RoomApi, RoomsApi } from './index.ts'
import type { JobId } from '../jobs/index.ts'
import type { HistoryPage, HistoryQuery } from './index.ts'

/** The status each refused image answers with. */
const IMAGE_STATUS = {
  unsupported: 415,
  'too-large': 422,
  unreadable: 422,
  missing: 400,
  unavailable: 501,
} as const satisfies Record<ImageErrorCode, number>

/** The status each refused file answers with. */
const FILE_STATUS = {
  'too-large': 413,
  full: 507,
  missing: 400,
  unavailable: 501,
} as const satisfies Record<FileErrorCode, number>

/**
 * Answers `run`'s response, or 400 when the rooms' or messages' rules
 * refuse it; a refused image or file answers with its `code` for the client to word.
 */
async function refusable(c: Context, run: () => Promise<Response>) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof RoomError || error instanceof MessageError) {
      return c.json({ error: error.message }, 400)
    }
    if (error instanceof ImageError) {
      return c.json(
        { error: error.message, code: error.code },
        IMAGE_STATUS[error.code],
      )
    }
    if (error instanceof FileError) {
      return c.json(
        { error: error.message, code: error.code },
        FILE_STATUS[error.code],
      )
    }
    throw error
  }
}

const idOf = (c: Context) => Number(c.req.param('room')) as RoomId

/** The room asked for. Someone else's DM is no such room, so nobody learns it exists. */
const findRoom = async (rooms: RoomsApi, c: Context<AccessEnv>) =>
  found(await rooms.get(idOf(c), c.get('author').id), 'room')

/**
 * Uploading a file for a message to carry, as its raw bytes, named by
 * `?name=`, and downloading one a message or reply carries. As with images,
 * any room's history reaches a file: knowing its ID means having been shown
 * it. Apart from `roomRoutes` so it's mounted outside the body limit
 * the other routes share: it streams to the store, up to `FILE_LIMITS.bytes`.
 */
export const fileRoutes = (rooms: RoomsApi, files: FilesApi) =>
  new Hono<AccessEnv>()
    .post('/:room/files', can('rooms.post'), (c) =>
      refusable(c, async () => {
        await findRoom(rooms, c)
        const body = c.req.raw.body ?? new Blob([]).stream()
        return c.json(
          await files.upload(
            c.req.query('name') ?? '',
            body as unknown as AsyncIterable<Uint8Array>,
          ),
          201,
        )
      }),
    )
    .get('/:room/files/:file', can('rooms.history'), async (c) => {
      await findRoom(rooms, c)
      return download(found(await files.open(c.req.param('file')), 'file'))
    })

/** A tool request's familiar, tool and args, if the body has them right. */
const toolRequest = (body: unknown) => {
  const { familiar, tool, args } = (body ?? {}) as Record<string, unknown>
  return Number.isSafeInteger(familiar) &&
    typeof tool === 'string' &&
    typeof args === 'object' &&
    args !== null &&
    !Array.isArray(args)
    ? { familiar: familiar as number, tool, args: args as JsonObject }
    : undefined
}

/** Where a run says it's from, if it's well formed. */
const runOrigin = (from: unknown): RunOrigin | undefined => {
  const { notice, action, card } = (from ?? {}) as Record<string, unknown>
  if (typeof card === 'string') {
    return card && card.length <= MESSAGE_LIMITS.requestId
      ? { card }
      : undefined
  }
  return Number.isSafeInteger(notice) && Number.isSafeInteger(action)
    ? { notice: notice as EntryId, action: action as number }
    : undefined
}

/** The most sources one live stream watches. */
const MAX_LIVE = 100

/** One source a live stream asks for, if it's well formed. */
const liveSource = (body: unknown): Omit<LiveRequest, 'room'> | undefined => {
  const { familiar, source } = (body ?? {}) as Record<string, unknown>
  const { connection, resource, webhook, subject, every, ...rest } = (source ??
    {}) as Record<string, unknown>
  const from = (source: LiveSource) =>
    Number.isSafeInteger(familiar)
      ? { familiar: familiar as FamiliarId, source }
      : undefined
  if (typeof connection === 'string' && typeof resource === 'string') {
    return from({ connection, resource })
  }
  if (
    typeof webhook === 'string' &&
    (subject === undefined || typeof subject === 'string')
  ) {
    return from({ webhook, ...(subject !== undefined && { subject }) })
  }
  const call = toolRequest({ familiar, ...rest })
  return call && (every === undefined || Number.isFinite(every))
    ? from({
        tool: call.tool,
        args: call.args,
        ...(every !== undefined && { every: every as number }),
      })
    : undefined
}

/** The sources a live stream's body asks for, or a 400. */
const liveSources = async (c: Context) => {
  const body = (await c.req.json().catch(() => undefined)) as
    { sources?: unknown } | undefined
  const sources = Array.isArray(body?.sources)
    ? body.sources.map(liveSource)
    : []
  if (
    !sources.length ||
    sources.length > MAX_LIVE ||
    sources.includes(undefined)
  ) {
    throw new HTTPException(400, {
      res: Response.json(
        {
          error: `sources is a list of 1 to ${MAX_LIVE}, each { familiar, source }`,
        },
        { status: 400 },
      ),
    })
  }
  return sources as Omit<LiveRequest, 'room'>[]
}

/**
 * A named room's setup, as far as the body gives it; `RoomsApi` checks the
 * rest. A change may unarchive it with `archived: false`.
 */
const setup = validator('json', (body, c) => {
  const { name, familiars, archived } = (body ?? {}) as Record<string, unknown>
  if (
    (name !== undefined && typeof name !== 'string') ||
    (familiars !== undefined &&
      !(Array.isArray(familiars) && familiars.every(Number.isSafeInteger))) ||
    (archived !== undefined && archived !== false)
  ) {
    return c.json(
      {
        error:
          'name must be text, familiars Familiar IDs, and archived only false',
      },
      400,
    )
  }
  // IDs on the wire are plain numbers; `RoomsApi` checks they're Familiars.
  return { name, familiars, archived } as {
    name?: string
    familiars?: number[]
    archived?: false
  }
})

/**
 * Rooms, mounted at `/rooms`: the ones the person asking sees, setting them
 * up, and each room's messages, history, Stop and `/events`. Message
 * attribution comes only from the host, never the body.
 */
export function roomRoutes(
  rooms: RoomsApi,
  images: ImagesApi,
  tools: ToolRunsApi,
  live: LiveApi,
) {
  const roomOf = (c: Context<AccessEnv>) => findRoom(rooms, c)

  return (
    new Hono<AccessEnv>()
      // Every named room and the person's own DMs.
      .get('/', can('rooms.list'), async (c) =>
        c.json(await rooms.list(c.get('author').id), 200),
      )
      .post('/', can('rooms.create'), setup, (c) =>
        refusable(c, async () => {
          const { archived: _, ...setup } = c.req.valid('json')
          return c.json(
            {
              id: await rooms.create(setup as RoomSetup),
            },
            201,
          )
        }),
      )
      .patch('/:room', can('rooms.update'), setup, (c) =>
        refusable(c, async () => {
          await roomOf(c)
          await rooms.update(idOf(c), c.req.valid('json') as RoomChange)
          return c.body(null, 204)
        }),
      )
      // Hides a named room and closes it, keeping its history.
      .delete('/:room', can('rooms.archive'), (c) =>
        refusable(c, async () => {
          await roomOf(c)
          await rooms.archive(idOf(c))
          return c.body(null, 204)
        }),
      )
      .post(
        '/:room/messages',
        can('rooms.post'),
        // Only the shape here: `post` owns the bounds, for every caller.
        validator('json', (body, c) => {
          if (typeof body?.text !== 'string') {
            return c.json({ error: 'text is required' }, 400)
          }
          if (typeof body.requestId !== 'string') {
            return c.json({ error: 'requestId is required' }, 400)
          }
          if (body.mentions !== undefined && !Array.isArray(body.mentions)) {
            return c.json({ error: 'mentions must be a list' }, 400)
          }
          if (body.images !== undefined && !Array.isArray(body.images)) {
            return c.json({ error: 'images must be a list of image IDs' }, 400)
          }
          if (body.files !== undefined && !Array.isArray(body.files)) {
            return c.json({ error: 'files must be a list of file IDs' }, 400)
          }
          return {
            text: body.text as string,
            requestId: body.requestId as string,
            ...(body.mentions !== undefined && {
              mentions: body.mentions as Mention[],
            }),
            ...(body.images !== undefined && {
              images: body.images as string[],
            }),
            ...(body.files !== undefined && {
              files: body.files as string[],
            }),
          }
        }),
        (c) =>
          refusable(c, async () => {
            const room = await roomOf(c)
            const entry = await room.post({
              author: c.get('author'),
              ...c.req.valid('json'),
            })
            return c.json({ entry }, 202)
          }),
      )
      // An image for a message to carry, as its raw bytes, of any type:
      // core reads what it is. Kept a day for a message to claim it.
      .post('/:room/images', can('rooms.post'), (c) =>
        refusable(c, async () => {
          await roomOf(c)
          const bytes = new Uint8Array(await c.req.arrayBuffer())
          return c.json(await images.upload(bytes), 201)
        }),
      )
      // A stored image. Its ID is a hash of its bytes, so it never changes.
      // Any room's history reaches it: knowing the hash means having had it.
      .get('/:room/images/:image', can('rooms.history'), async (c) => {
        await roomOf(c)
        const image = found(await images.get(c.req.param('image')), 'image')
        return c.body(image.bytes as Uint8Array<ArrayBuffer>, 200, {
          'Content-Type': image.mimeType,
          ETag: `"${c.req.param('image')}"`,
          'Cache-Control': 'private, max-age=31536000, immutable',
        })
      })
      // A host's note, which Familiars are shown but no one answers.
      .post(
        '/:room/notes',
        can('rooms.note'),
        validator('json', (body, c) => {
          if (typeof body?.text !== 'string') {
            return c.json({ error: 'text is required' }, 400)
          }
          if (typeof body.requestId !== 'string') {
            return c.json({ error: 'requestId is required' }, 400)
          }
          return { text: body.text, requestId: body.requestId }
        }),
        (c) =>
          refusable(c, async () => {
            const entry = await (await roomOf(c)).note(c.req.valid('json'))
            return c.json({ entry }, 202)
          }),
      )
      // Marks the room read by whoever asks, up to an entry they've seen.
      .post(
        '/:room/read',
        can('rooms.read'),
        validator('json', (body, c) => {
          const entry = (body as { entry?: unknown } | null)?.entry
          if (!Number.isSafeInteger(entry)) {
            return c.json({ error: 'entry must be an entry ID' }, 400)
          }
          return { entry: entry as number }
        }),
        async (c) => {
          const room = await roomOf(c)
          await room.read(
            c.get('author').id,
            c.req.valid('json').entry as EntryId,
          )
          return c.body(null, 204)
        },
      )
      .get(
        '/:room/history',
        can('rooms.history'),
        // Pi's entry query, its bounds inclusive, with a page size capped for HTTP.
        validator('query', (query, c) => {
          const number = (key: string) =>
            query[key] === undefined ? undefined : Number(query[key])
          const minEntryId = number('minEntryId') as EntryId | undefined
          const maxEntryId = number('maxEntryId') as EntryId | undefined
          const limit = number('limit') ?? 50
          const { order = 'descending' } = query
          if (
            ![minEntryId, maxEntryId].every(
              (id) => id === undefined || Number.isSafeInteger(id),
            ) ||
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 200 ||
            (order !== 'ascending' && order !== 'descending')
          ) {
            return c.json(
              { error: 'Invalid history bounds, order or limit' },
              400,
            )
          }
          const parsed: HistoryQuery & { limit?: number } = {
            minEntryId,
            maxEntryId,
            order,
            limit,
          }
          return parsed
        }),
        async (c) => {
          const { limit = 50, ...query } = c.req.valid('query')
          const page = await (await roomOf(c)).history(query, limit)
          // Avoid Hono expanding Pi's recursive JSON types.
          return c.json(page) as unknown as TypedResponse<
            HistoryPage,
            200,
            'json'
          >
        },
      )
      // A person running one of a Familiar's tools, with no model, such as
      // from a button: recorded here. Attribution comes only from the host.
      .post(
        '/:room/tools/run',
        can('tools.run'),
        validator('json', (body, c) => {
          const run = toolRequest(body)
          const { approved, requestId, from } = (body ?? {}) as Record<
            string,
            unknown
          >
          const origin = from === undefined ? undefined : runOrigin(from)
          if (
            !run ||
            (approved !== undefined && typeof approved !== 'boolean') ||
            (from !== undefined && !origin) ||
            typeof requestId !== 'string' ||
            requestId.length > MESSAGE_LIMITS.requestId
          ) {
            return c.json(
              {
                error:
                  'familiar, tool, args (an object) and requestId are required; approved is a boolean; from is { notice, action } or { card }',
              },
              400,
            )
          }
          return {
            ...run,
            requestId,
            ...(approved === true && { approved: true }),
            ...(origin && { from: origin }),
          }
        }),
        (c) =>
          refusable(c, async () => {
            await roomOf(c)
            const { familiar, ...run } = c.req.valid('json')
            const result = await tools.run({
              ...run,
              familiar: familiar as FamiliarId,
              room: idOf(c),
              author: c.get('author'),
            })
            return c.json(result as ToolRun, 200)
          }),
      )
      // A read-only tool's text, such as for a host to poll. Never recorded.
      .post(
        '/:room/tools/read',
        can('tools.read'),
        validator('json', (body, c) => {
          const run = toolRequest(body)
          return (
            run ??
            c.json(
              { error: 'familiar, tool and args (an object) are required' },
              400,
            )
          )
        }),
        async (c) => {
          await roomOf(c)
          const { familiar, ...read } = c.req.valid('json')
          const result = await tools.read({
            ...read,
            familiar: familiar as FamiliarId,
          })
          return c.json(result as ToolRead, 200)
        },
      )
      // Tries a failed reply's turn again.
      .post(
        '/:room/retry',
        can('rooms.retry'),
        validator('json', (body, c) => {
          const reply = (body as { reply?: unknown } | null)?.reply
          if (!Number.isSafeInteger(reply)) {
            return c.json({ error: 'reply must be an entry ID' }, 400)
          }
          return { reply: reply as number }
        }),
        (c) =>
          refusable(c, async () => {
            const room = await roomOf(c)
            await room.retry(c.req.valid('json').reply as EntryId)
            return c.body(null, 202)
          }),
      )
      // Stops every turn in the room, and nothing elsewhere.
      .post('/:room/stop', can('rooms.stop'), async (c) => {
        await (await roomOf(c)).stop()
        return c.body(null, 202)
      })
      // Stops a background job of the room's. One that has ended is no error.
      .post('/:room/jobs/:job/stop', can('jobs.stop'), async (c) => {
        const job = Number(c.req.param('job')) as JobId
        await (await roomOf(c)).stopJob(job)
        return c.body(null, 202)
      })
      // The room's log, then its turns and jobs in progress, live. A client that
      // reconnects asks `from` the entry after its newest, to miss nothing.
      .get(
        '/:room/events',
        validator('query', ({ from }, c) => {
          const entry = from === undefined ? undefined : Number(from)
          if (entry !== undefined && !Number.isSafeInteger(entry)) {
            return c.json({ error: 'from must be an entry ID' }, 400)
          }
          // Pi's window: `{}` is its default, the newest entries.
          const window: { from?: EntryId } =
            entry === undefined ? {} : { from: entry as EntryId }
          return window
        }),
        (c) => {
          const window = c.req.valid('query')
          // Found only once the stream is allowed.
          let room: RoomApi
          return streamEvents(
            c,
            [
              {
                operation: 'events.room',
                open: async (stream) => {
                  await stream.view(() => room.watch(window))
                  await stream.document('turns', () => room.watchTurns())
                  await stream.document('jobs', () => room.watchJobs())
                },
              },
            ],
            { room: idOf(c) },
            async () => {
              room = await roomOf(c)
            },
          )
        },
      )
      // Live values, such as for the cards on screen, by their place in the
      // body. A POST, as what to watch can outgrow a URL.
      .post('/:room/live/events', (c) => {
        // The path is only readable until the stream starts.
        const room = idOf(c)
        // Read only once the stream is allowed.
        let sources: Omit<LiveRequest, 'room'>[]
        return streamEvents(
          c,
          [
            {
              operation: 'events.live',
              open: async (stream) => {
                sources.forEach((request, source) =>
                  stream.onEnd(
                    live.watch({ room, ...request }, (update) => {
                      void stream
                        .send({ event: 'live', data: { source, update } })
                        .catch(() => {})
                    }),
                  ),
                )
              },
            },
          ],
          { room },
          async () => {
            await roomOf(c)
            sources = await liveSources(c)
          },
        )
      })
  )
}
