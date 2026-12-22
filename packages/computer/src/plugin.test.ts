import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import {
  memorySecrets,
  openWorkspace,
  type FamiliarId,
  type FileStore,
} from '@familiar-ai/core'
import type { JsonObject } from '@familiar-ai/core/extensions'
import { replyTo } from '@familiar-ai/core/diagnostics'
import { createModels, type Context } from '@familiar-ai/core/models'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { createHttpApi } from '@familiar-ai/core/http'
import { MemoryStorage } from '@familiar-ai/core/storage/memory'
import { expect, onTestFinished, test } from 'vitest'
import { computer, type ComputerExports, type ComputerHost } from './index.ts'

/** Keeps what Familiar committed when it closes, so it can reopen. */
class ReopenableStorage extends MemoryStorage {
  override async close() {}
}

const owner = { id: 'owner', name: 'Owner' }

const call = (name: string, args: JsonObject) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

/** The text of the latest tool result the model was given. */
const lastResult = (context: Context) =>
  context.messages
    .findLast((message) => message.role === 'toolResult')
    ?.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n') ?? ''

/** A workspace whose computers are `host`, with the computer tools allowed to run without asking. */
async function open(
  host: ComputerHost,
  storage = new ReopenableStorage(),
  secrets = memorySecrets(),
  exports?: ComputerExports,
  files?: FileStore,
) {
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const workspace = await openWorkspace({
    storage,
    secrets,
    models,
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    codemodeSandbox: new CodemodeSandbox(),
    files,
    plugins: [computer({ host, exports, files })],
    defaultCapabilities: { plugins: ['computer'] },
  })
  await workspace.connections.updateToolSettings(
    { kind: 'plugin', name: 'computer' },
    'run_command',
    { askBeforeRunning: false },
  )
  const dm = async (familiar: FamiliarId) =>
    (await workspace.rooms.get(await workspace.rooms.dm(familiar, owner.id)))!
  return { faux, workspace, dm, storage }
}

/** A host that records calls and answers each with `answer`. */
function fakeHost(answer: (signal?: AbortSignal) => Promise<string>) {
  const calls: { familiar: FamiliarId; tool: string }[] = []
  const host: ComputerHost = {
    call: async (familiar, tool, _args, signal) => {
      calls.push({ familiar, tool })
      return { content: [{ type: 'text', text: await answer(signal) }] }
    },
    screen: async () => undefined,
    control: async () => {
      throw new Error('Not here.')
    },
    sync: async () => {},
    status: async () => ({ state: 'running', awake: ['desktop'] }),
    inspect: async (familiar) => ({ doing: [{ tool: `${familiar}'s` }] }),
    summary: async () => ({ computers: [] }),
    close: async () => {},
  }
  return { host, calls }
}

test("each call goes to the calling Familiar's own computer", async () => {
  const { host, calls } = fakeHost(async () => 'hello')
  const { faux, workspace, dm } = await open(host)
  onTestFinished(() => workspace.dismiss())
  await workspace.familiars.create({ name: 'Ada' })
  const bo = await workspace.familiars.create({ name: 'Bo' })

  let result = ''
  faux.setResponses([
    call('run_command', { command: 'echo hello' }),
    (context: Context) => {
      result = lastResult(context)
      return fauxAssistantMessage('Done.')
    },
  ])
  const room = await dm(bo.id)
  await replyTo(
    room,
    await room.post({ author: owner, text: 'Run it', requestId: 'run' }),
  )
  expect(calls).toEqual([{ familiar: bo.id, tool: 'run_command' }])
  expect(result).toBe('hello')
})

test('an action a restart interrupts is reported, not run again', async () => {
  // Runs until stopped, as a real computer's call does when its host closes.
  const { host, calls } = fakeHost(
    (signal) =>
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason)),
      ),
  )
  const { faux, workspace, dm, storage } = await open(host)
  const ada = await workspace.familiars.create({ name: 'Ada' })
  faux.setResponses([call('run_command', { command: 'make' })])
  const entry = await (
    await dm(ada.id)
  ).post({ author: owner, text: 'Build it', requestId: 'build' })
  await expect.poll(() => calls.length).toBe(1)
  await workspace.dismiss()

  const reopened = await open(host, storage)
  onTestFinished(() => reopened.workspace.dismiss())
  let result = ''
  reopened.faux.setResponses([
    (context: Context) => {
      result = lastResult(context)
      return fauxAssistantMessage('It was interrupted.')
    },
  ])
  await replyTo(await reopened.dm(ada.id), entry)
  expect(calls).toHaveLength(1)
  expect(result).toMatch(/interrupted/i)
})

test("a Familiar's computer in detail is its host's, on the plugin's routes", async () => {
  const { host } = fakeHost(async () => '')
  const { workspace } = await open(host)
  onTestFinished(() => workspace.dismiss())
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const app = createHttpApi(workspace, {
    authenticate: () => owner,
    allow: () => true,
  })
  const response = await app.request(
    `/plugins/computer/familiars/${ada.id}/inspect`,
  )
  expect(await response.json()).toEqual({ doing: [{ tool: `${ada.id}'s` }] })
})

test("saved logins are one per site and username, each Familiar's own, and go when it's removed", async () => {
  const { host } = fakeHost(async () => '')
  const secrets = memorySecrets()
  const { workspace } = await open(host, undefined, secrets)
  onTestFinished(() => workspace.dismiss())
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const bo = await workspace.familiars.create({ name: 'Bo' })
  const app = createHttpApi(workspace, {
    authenticate: () => owner,
    allow: () => true,
  })
  const path = (id: FamiliarId) => `/plugins/computer/familiars/${id}/logins`
  const send = (id: FamiliarId, method: string, body: object) =>
    app.request(path(id), {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const login = {
    origin: 'https://example.com',
    username: 'ada',
    password: 'first',
  }

  await Promise.all([
    send(ada.id, 'PUT', login),
    send(ada.id, 'PUT', { ...login, password: 'second' }),
    send(ada.id, 'PUT', { ...login, username: 'other' }),
  ])
  expect(await (await app.request(path(ada.id))).json()).toEqual([
    { origin: login.origin, username: 'ada' },
    { origin: login.origin, username: 'other' },
  ])
  expect(await (await app.request(path(bo.id))).json()).toEqual([])
  expect(
    (await send(bo.id, 'PUT', { ...login, origin: 'http://example.com' }))
      .status,
  ).toBe(400)
  expect(
    (await send(ada.id, 'DELETE', { origin: login.origin, username: 'other' }))
      .status,
  ).toBe(204)

  const saved = () =>
    secrets.get(
      { kind: 'plugin', name: 'computer' },
      `familiar/${ada.id}/logins`,
    )
  expect(JSON.parse((await saved())!)).toEqual([
    { ...login, password: 'second' },
  ])
  await workspace.familiars.remove(ada.id)
  expect(await saved()).toBeUndefined()
})

test('a login saved privately in the chat signs in, and its password never reaches storage', async () => {
  const password = 'dummy-private-password'
  const written: string[] = []
  class WatchedStorage extends ReopenableStorage {
    override commit(...args: Parameters<ReopenableStorage['commit']>) {
      written.push(
        JSON.stringify(args[0], (_key, value: unknown) =>
          typeof value === 'bigint' ? String(value) : value,
        ),
      )
      return super.commit(...args)
    }
  }
  const { host } = fakeHost(async () => '')
  const sent: unknown[] = []
  host.call = async (_id, tool, args) => {
    sent.push({ tool, args })
    return { content: [{ type: 'text', text: 'Submitted the login.' }] }
  }
  const { faux, workspace, dm } = await open(host, new WatchedStorage())
  onTestFinished(() => workspace.dismiss())
  await workspace.connections.updateToolSettings(
    { kind: 'plugin', name: 'computer' },
    'sign_in',
    { askBeforeRunning: false },
  )
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const room = await dm(ada.id)
  let runs = 0
  const run = async (name: string, args: JsonObject) => {
    let result = ''
    faux.setResponses([
      call(name, args),
      (context: Context) => {
        result = lastResult(context)
        return fauxAssistantMessage('Done.')
      },
    ])
    const entry = await room.post({
      author: owner,
      text: name,
      requestId: `run-${runs++}`,
    })
    return { entry, result: async () => (await replyTo(room, entry), result) }
  }

  const request = await run('request_login', {
    site: 'https://example.com/login',
  })
  const watch = await room.watchTurns()
  watch.start(async () => {})
  onTestFinished(async () => void (await watch.stop()))
  const asked = () =>
    Object.values(watch.value).flatMap((turn) =>
      'questions' in turn ? (turn.questions ?? []) : [],
    )[0]
  await expect.poll(asked).toMatchObject({ kind: 'private' })
  const question = asked()!
  await workspace.questions.answer(ada.id, question.id, {
    action: 'accept',
    content: { username: 'ada', password },
  })
  expect(await request.result()).toContain('Saved the login for ada')

  const controls = { username: 'e1', password: 'e2', submit: 'e3' }
  const unknown = await run('sign_in', {
    site: 'https://example.com',
    username: 'bo',
    controls,
  })
  expect(await unknown.result()).toContain('No login is saved for bo')
  const signIn = await run('sign_in', {
    site: 'https://example.com',
    username: 'ada',
    controls,
  })
  expect(await signIn.result()).toBe('Submitted the login.')
  expect(sent).toEqual([
    {
      tool: 'browser_sign_in',
      args: {
        origin: 'https://example.com',
        username: 'ada',
        password,
        controls,
      },
    },
  ])
  expect(written.join('')).not.toContain(password)
})

test("export_file saves every chunk in order without asking, and a failure is the Familiar's to read", async () => {
  const { host } = fakeHost(async () => '')
  const file = 'G28\nG90\n'
  host.call = async (_id, _tool, args) => {
    const offset = args.offset as number
    if (args.path === 'missing') {
      return { content: [{ type: 'text', text: 'No file.' }], isError: true }
    }
    const blob = btoa(file.slice(offset, offset + 3))
    return {
      content: [
        ...(offset ? [] : [{ type: 'text' as const, text: 'It just woke.' }]),
        { type: 'resource', resource: { uri: 'file:///part.gcode', blob } },
      ],
    }
  }
  const saved: { name: string; text: string }[] = []
  const { faux, workspace, dm } = await open(host, undefined, undefined, {
    save: async (name, bytes) => {
      let text = ''
      for await (const part of bytes) {
        text += new TextDecoder().decode(part)
      }
      saved.push({ name, text })
      return '/exports/1/part.gcode'
    },
  })
  onTestFinished(() => workspace.dismiss())
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const results: string[] = []
  faux.setResponses([
    call('export_file', { path: 'out/part.gcode' }),
    (context: Context) => {
      results.push(lastResult(context))
      return call('export_file', { path: 'missing' })
    },
    (context: Context) => {
      results.push(lastResult(context))
      return fauxAssistantMessage('Done.')
    },
  ])
  const room = await dm(ada.id)
  await replyTo(
    room,
    await room.post({ author: owner, text: 'Export', requestId: 'export' }),
  )
  expect(saved).toEqual([{ name: 'part.gcode', text: file }])
  expect(results).toEqual([
    'Exported to /exports/1/part.gcode\n\nIt just woke.',
    'Not exported: No file.',
  ])
})

test('import_file copies a sent file whole, in parts the agent takes, without asking', async () => {
  const { host } = fakeHost(async () => '')
  const size = 2 * 1024 * 1024 + 3
  const sent = Uint8Array.from({ length: size }, (_, index) => index % 251)
  const copied = new Uint8Array(size)
  const parts: number[] = []
  host.call = async (_id, _tool, args) => {
    const offset = args.offset as number
    const part = Uint8Array.from(atob(args.blob as string), (char) =>
      char.charCodeAt(0),
    )
    copied.set(part, offset)
    parts.push(part.length)
    return {
      content: offset ? [] : [{ type: 'text', text: 'It just woke.' }],
      ...(args.done === true && {
        structuredContent: { path: `/home/Downloads/${args.name}` },
      }),
    }
  }
  const ref = { id: 'f1', name: 'bracket.stl', size }
  const { faux, workspace, dm } = await open(
    host,
    undefined,
    undefined,
    undefined,
    {
      save: async () => ref,
      open: async (id) =>
        id === ref.id
          ? {
              ...ref,
              bytes: (async function* () {
                yield sent
              })(),
            }
          : undefined,
    },
  )
  onTestFinished(() => workspace.dismiss())
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const results: string[] = []
  faux.setResponses([
    call('import_file', { id: ref.id }),
    (context: Context) => {
      results.push(lastResult(context))
      return call('import_file', { id: 'other' })
    },
    (context: Context) => {
      results.push(lastResult(context))
      return fauxAssistantMessage('Done.')
    },
  ])
  const room = await dm(ada.id)
  await replyTo(
    room,
    await room.post({
      author: owner,
      text: '',
      files: [ref.id],
      requestId: 'import',
    }),
  )
  expect(Buffer.compare(copied, sent)).toBe(0)
  expect(parts).toEqual([1024 * 1024, 1024 * 1024, 3, 0])
  expect(results).toEqual([
    'Imported to /home/Downloads/bracket.stl\n\nIt just woke.',
    expect.stringMatching(/^Not imported: that file is no longer kept/),
  ])
})

test("a file goes from the computer to its browser and back whole, unless it's too big for a page", async () => {
  const { host } = fakeHost(async () => '')
  const size = 1024 * 1024 + 3
  const bytes = Buffer.from(
    Uint8Array.from({ length: size }, (_, index) => index % 251),
  )
  const written: Record<string, Buffer[]> = {}
  host.call = async (_id, tool, args) => {
    if (tool === 'export_file' || tool === 'browser_download') {
      const offset = args.offset as number
      const blob = bytes
        .subarray(offset, offset + 1024 * 1024)
        .toString('base64')
      return {
        content: [{ type: 'resource', resource: { uri: 'file:///a', blob } }],
        structuredContent: {
          name: 'a.bin',
          size: args.path === 'big' ? 50 * 1024 * 1024 : size,
        },
      }
    }
    ;(written[tool] ??= []).push(Buffer.from(args.blob as string, 'base64'))
    return {
      content: args.done ? [{ type: 'text', text: 'Page: Photos' }] : [],
      structuredContent: { path: `/home/Downloads/${args.name}` },
    }
  }
  const { faux, workspace, dm } = await open(host)
  onTestFinished(() => workspace.dismiss())
  await workspace.connections.updateToolSettings(
    { kind: 'plugin', name: 'computer' },
    'browser_upload',
    { askBeforeRunning: false },
  )
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const results: string[] = []
  const then = (next: ReturnType<typeof call>) => (context: Context) => {
    results.push(lastResult(context))
    return next
  }
  faux.setResponses([
    call('browser_upload', { ref: 'e1', path: 'big' }),
    then(call('browser_upload', { ref: 'e1', path: 'a.bin' })),
    then(call('browser_download', { id: 'd1' })),
    then(fauxAssistantMessage('Done.')),
  ])
  const room = await dm(ada.id)
  await replyTo(
    room,
    await room.post({ author: owner, text: 'Send it', requestId: 'files' }),
  )
  expect(results).toEqual([
    'Not uploaded: the file is 50 MiB or more.',
    'The page has a.bin. It may still need submitting.\n\nPage: Photos',
    expect.stringMatching(/^Downloaded to \/home\/Downloads\/a\.bin/),
  ])
  for (const tool of ['browser_upload', 'import_file']) {
    expect(Buffer.concat(written[tool]!).equals(bytes)).toBe(true)
  }
})

test("send_file attaches a file from the computer to the reply, and a failure is the Familiar's to read", async () => {
  const { host } = fakeHost(async () => '')
  const file = 'solid part'
  host.call = async (_id, tool, args) => {
    expect(tool).toBe('export_file')
    if (args.path === 'missing') {
      return { content: [{ type: 'text', text: 'No file.' }], isError: true }
    }
    const offset = args.offset as number
    const blob = btoa(file.slice(offset, offset + 4))
    return {
      content: [{ type: 'resource', resource: { uri: 'file:///part', blob } }],
    }
  }
  let kept = ''
  const { faux, workspace, dm } = await open(
    host,
    undefined,
    undefined,
    undefined,
    {
      save: async (name, bytes) => {
        for await (const part of bytes) {
          kept += new TextDecoder().decode(part)
        }
        return { id: 'f1', name, size: kept.length }
      },
      open: async () => undefined,
    },
  )
  onTestFinished(() => workspace.dismiss())
  const ada = await workspace.familiars.create({ name: 'Ada' })
  const results: string[] = []
  faux.setResponses([
    call('send_file', { path: 'missing' }),
    (context: Context) => {
      results.push(lastResult(context))
      return call('send_file', { path: 'out/part.stl' })
    },
    (context: Context) => {
      results.push(lastResult(context))
      return fauxAssistantMessage('Here it is.')
    },
  ])
  const room = await dm(ada.id)
  const reply = await replyTo(
    room,
    await room.post({ author: owner, text: 'Send it', requestId: 'send' }),
  )
  expect(kept).toBe(file)
  expect(results).toEqual([
    'Not sent: No file.',
    'Attached part.stl to your reply.',
  ])
  expect(reply.files).toEqual([
    { id: 'f1', name: 'part.stl', size: file.length },
  ])
})
