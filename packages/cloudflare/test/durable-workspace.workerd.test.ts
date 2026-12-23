import { localMinute } from '@familiar-ai/core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestHarness, type TestHarness } from 'wrangler'
import { MCP_TOKEN, REMINDER, SLOW_REPLY } from './model.ts'

// DurableWorkspace in workerd, through the test Worker beside this file: what
// it promises across eviction, reloads and termination. Its heartbeat is a
// second, so lost work resumes within seconds.
const ZONE = 'Europe/London'
const HEARTBEAT_MS = 1_000

let server: TestHarness
let url: URL

beforeAll(async () => {
  server = createTestHarness({
    root: import.meta.dirname,
    workers: [{ configPath: './wrangler.jsonc' }],
  })
  url = (await server.listen()).url
})

afterAll(() => server?.close())

const api = (bot: string, path: string, method = 'GET', body?: unknown) =>
  server.fetch(`/${bot}/api${path}`, {
    method,
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })

/** The owner's DM with the bot's one Familiar, created on first use. */
const dms = new Map<string, number>()
const dm = async (bot: string) => {
  if (!dms.has(bot)) {
    const [familiar] = (await (await api(bot, '/familiars')).json()) as {
      id: number
    }[]
    const { room } = (await (
      await api(bot, `/familiars/${familiar.id}/dm`, 'POST')
    ).json()) as { room: number }
    dms.set(bot, room)
  }
  return dms.get(bot)!
}

const send = async (bot: string, text: string) =>
  api(bot, `/rooms/${await dm(bot)}/messages`, 'POST', {
    text,
    requestId: crypto.randomUUID(),
  })

type Status = { alarm: number | null; instance: string }

const status = async (bot: string) =>
  (await (await server.fetch(`/${bot}/status`)).json()) as Status

type Message = {
  role: string
  content: { type: string; text?: string }[]
  stopReason?: string
  timestamp?: number
}

/** Everything the bot's model said in the DM, oldest first, once copied there. */
const replies = async (bot: string) => {
  const response = await server.fetch(
    `/${bot}/api/rooms/${await dm(bot)}/history?maxEntryId=${Number.MAX_SAFE_INTEGER}`,
  )
  expect(response.status).toBe(200)
  const { items } = (await response.json()) as {
    items: { kind: string; data: { messages?: Message[] } }[]
  }
  return items
    .toReversed()
    .filter((entry) => entry.kind === 'familiar.reply')
    .flatMap((entry) => entry.data.messages ?? [])
    .filter((message) => message.role === 'assistant')
}

const textOf = (message: Message) =>
  message.content.map((part) => part.text ?? '').join('')

const notifications = async (bot: string) =>
  (await (await server.fetch(`/${bot}/notifications`)).json()) as string[]

/** Every instance of the bot that has started, read without starting it. */
const starts = async (bot: string) =>
  (await (await server.fetch(`/${bot}/starts`)).json()) as string[]

/**
 * The alarm once nothing runs: a sleep, not a heartbeat. A request arms a
 * heartbeat first, which its alarm then settles.
 */
const settled = async (bot: string) => {
  await expect
    .poll(
      async () => {
        const { alarm } = await status(bot)
        return alarm !== null && alarm > Date.now() + 5 * HEARTBEAT_MS
      },
      { timeout: 60_000, interval: 200 },
    )
    .toBe(true)
  return (await status(bot)).alarm!
}

/** The one question the owner's DM shows, read from the room's live stream. */
const waitingQuestion = async (bot: string) => {
  const response = await api(bot, `/rooms/${await dm(bot)}/events`)
  const decoder = new TextDecoder()
  let text = ''
  // Leaving the loop cancels the stream, so it doesn't hold the object.
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk, { stream: true })
    const id = /"questions":\[\{.*?"id":"(\d+)"/.exec(text)?.[1]
    if (id) {
      return id
    }
  }
  throw new Error('The stream ended without a question.')
}

const evict = (bot: string) =>
  server.getWorker().evictDurableObject('Bot', { name: bot })

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a reminder fires from its alarm, whether the object was evicted or stayed in memory', async () => {
  // Whole minutes, far enough ahead to evict before it's due.
  const due = Math.ceil((Date.now() + 15_000) / 60_000) * 60_000
  for (const bot of ['evicted', 'live']) {
    await send(bot, `remind ${localMinute(due, ZONE)} stretch`)
    expect(await settled(bot)).toBe(due)
  }
  const { instance } = await status('live')

  await evict('evicted')
  // The outbox is its own object: polling it doesn't start the evicted bot.
  // Polling the live bot's status keeps it in memory, so its alarm finds
  // the Familiar already open and must resume the reminder itself.
  await expect
    .poll(
      async () => [
        await notifications('evicted'),
        await notifications('live'),
        (await status('live')).instance,
      ],
      { timeout: due - Date.now() + 30_000, interval: 1_000 },
    )
    .toEqual([[REMINDER], [REMINDER], instance])

  // Memory's hourly clock is then the only sleep left.
  expect(localMinute(await settled('evicted'), ZONE)).toMatch(/ \d\d:00$/)
  expect(textOf((await replies('evicted')).at(-1)!)).toBe(REMINDER)
})

test('work cut off by a reload resumes from the heartbeat alarm', async () => {
  await send('interrupted', 'slow')
  // The request armed a heartbeat before its reply started.
  expect((await status('interrupted')).alarm).toBeLessThanOrEqual(
    Date.now() + HEARTBEAT_MS,
  )
  await sleep(500)
  const [first, ...others] = await starts('interrupted')
  expect(others).toEqual([])
  // Reloading the Worker, as a deploy does, drops every live object midway.
  // (Eviction is gentler: it waits for the reply to finish.)
  const reloading = Date.now()
  await server.update((options) => ({ ...options }))

  // Any request to the bot would restart it, so only its outbox is asked
  // until the heartbeat alarm has.
  await expect
    .poll(() => starts('interrupted'), { timeout: 60_000, interval: 200 })
    .toEqual([first, expect.any(String)])
  await settled('interrupted')
  const [retried, partial, ...rest] = (
    await replies('interrupted')
  ).toReversed()
  expect(rest).toEqual([])
  // Pi defers progress writes: a crash before the first flush leaves no partial.
  if (partial) {
    expect(partial).toMatchObject({ stopReason: 'aborted' })
  }
  expect(retried).toMatchObject({
    stopReason: 'stop',
    content: [{ type: 'text', text: SLOW_REPLY }],
  })
  // Streamed again after the reload.
  expect(retried.timestamp).toBeGreaterThan(reloading)
})

test('a terminated bot stays terminated, keeps its history and has no alarm', async () => {
  const due = Date.now() + 10 * 60_000
  await send('ended', `remind ${localMinute(due, ZONE)} stretch`)
  await settled('ended')
  await send('ended', 'slow')

  expect(
    (await server.fetch('/ended/terminate', { method: 'POST' })).status,
  ).toBe(204)
  expect((await status('ended')).alarm).toBeNull()
  expect((await send('ended', 'hello?')).status).toBe(410)
  expect(
    (
      await server.fetch(
        `/ended/api/rooms/${await dm('ended')}/history?maxEntryId=1`,
      )
    ).status,
  ).toBe(410)

  // A new instance reads the record and opens nothing.
  await evict('ended')
  expect((await send('ended', 'hello again?')).status).toBe(410)
  expect((await status('ended')).alarm).toBeNull()

  const storage = await server
    .getWorker()
    .getDurableObjectStorage('Bot', { name: 'ended' })
  // The two messages in the DM, which a room's copy dates; the chat's own
  // copy of each has no date.
  const [{ count }] = (await storage.exec(
    "SELECT count(*) AS count FROM pi_entries WHERE record ->> '$.kind' = 'familiar.message' AND record ->> '$.data.at' IS NOT NULL",
  )) as { count: number }[]
  expect(count).toBe(2)
})

test("a Familiar calls an MCP server's tool over the Worker's own fetch, and keeps its token through a reload", async () => {
  await api('mcp-user', '/mcp', 'POST', {
    name: 'test',
    mode: 'eager',
    transport: {
      type: 'http',
      url: new URL('/mcp', url).href,
      auth: { type: 'bearer' },
    },
  })
  await api('mcp-user', '/connections/mcp/test/secrets/token', 'PUT', {
    value: MCP_TOKEN,
  })
  const connected = () =>
    expect
      .poll(async () => (await api('mcp-user', '/connections')).json())
      .toContainEqual(
        expect.objectContaining({
          name: 'test',
          status: { type: 'connected' },
        }),
      )
  await connected()
  const [{ id }] = (await (await api('mcp-user', '/familiars')).json()) as {
    id: number
  }[]
  await api('mcp-user', `/familiars/${id}/capabilities`, 'PUT', {
    mcp: ['test'],
  })

  await send('mcp-user', 'greet')
  await expect
    .poll(async () => (await replies('mcp-user')).map(textOf).at(-1))
    .toBe('Hello from MCP.')

  // Connecting again needs the token read back from storage. A reload, as
  // the server's open event stream keeps the object from being evicted.
  const { instance } = await status('mcp-user')
  await server.update((options) => ({ ...options }))
  await connected()
  expect((await status('mcp-user')).instance).not.toBe(instance)
})

test('a question waits without keeping the object running, and is answered after it was evicted', async () => {
  const [{ id }] = (await (await api('asker', '/familiars')).json()) as {
    id: number
  }[]
  await api('asker', `/familiars/${id}/capabilities`, 'PUT', {
    plugins: ['lock'],
  })
  await send('asker', 'unlock')
  await expect.poll(() => notifications('asker')).toEqual(['Run unlock?'])
  // Only memory's hourly clock is left to wake for.
  await settled('asker')

  await evict('asker')
  const question = await waitingQuestion('asker')
  await settled('asker')
  expect(await starts('asker')).toHaveLength(2)
  expect(await notifications('asker')).toEqual(['Run unlock?'])

  const answered = await api(
    'asker',
    `/familiars/${id}/questions/${question}`,
    'POST',
    { action: 'accept' },
  )
  expect(answered.ok).toBe(true)
  await expect
    .poll(async () => (await replies('asker')).map(textOf).at(-1))
    .toBe('Unlocked.')
})

test("a plugin's WebSocket speaks first and reads binary messages", async () => {
  const [{ id }] = (await (await api('sockets', '/familiars')).json()) as {
    id: number
  }[]
  const socket = new WebSocket(
    new URL(`/sockets/api/plugins/sockets/familiars/${id}/echo`, url).href,
  )
  const received: unknown[] = []
  socket.addEventListener('message', ({ data }) => received.push(data))
  await expect.poll(() => received).toEqual(['opened'])
  socket.send(new Uint8Array([1]))
  await expect.poll(() => received).toEqual(['opened', 'binary'])
  socket.close()
})

test('ChatGPT sign-in gives a link and waits for the pasted address', async () => {
  expect((await api('sign-in', '/account/sign-in', 'POST')).status).toBe(202)
  await expect
    .poll(async () => (await api('sign-in', '/account')).json())
    .toMatchObject({
      status: 'signing-in',
      url: expect.stringContaining('https://auth.openai.com/'),
      paste: true,
    })
})
