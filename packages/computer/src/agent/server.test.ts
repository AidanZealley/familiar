import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, test, vi } from 'vitest'
import {
  ASLEEP,
  CONTROL_TOOL,
  EXPORT_TOOL,
  IMPORT_TOOL,
  INFO_TOOL,
  PERSON_USED,
} from '../tools.ts'
import { activity } from './activity.ts'
import { computerControl } from './control.ts'
import type { Browser } from './browser.ts'
import { computerServer } from './server.ts'

test('the agent sleeps once idle, never during a call or for a look, then runs nothing', async () => {
  let slept = false
  const browser = {
    tabs: async () => [],
  } as unknown as Browser
  const [agentSide, hostSide] = InMemoryTransport.createLinkedPair()
  await computerServer(
    browser,
    '/',
    activity(200, () => (slept = true)),
    computerControl(),
    { done: Promise.resolve(), takeNote: () => undefined },
  ).connect(agentSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(hostSide)
  const look = () => client.callTool({ name: INFO_TOOL, arguments: {} })

  // A call longer than the idle time keeps it awake.
  const command = { command: 'sleep 0.4' }
  const running = client.callTool({ name: 'run_command', arguments: command })
  await wait(300)
  expect(slept).toBe(false)
  await running

  // Looks don't keep it awake.
  for (let i = 0; i < 5; i++) {
    await look()
    await wait(60)
  }
  expect(slept).toBe(true)

  // Asleep, it runs nothing, and says so.
  const late = await client.callTool({
    name: 'run_command',
    arguments: command,
  })
  expect(late._meta?.[ASLEEP]).toBe(true)
})

test('a person holds control as long as their call: actions wait and never run, and the Familiar is told', async () => {
  let slept = false
  const home = mkdtempSync(join(tmpdir(), 'familiar-control-'))
  const browser = {
    tabs: async () => [],
  } as unknown as Browser
  const [agentSide, hostSide] = InMemoryTransport.createLinkedPair()
  await computerServer(
    browser,
    home,
    activity(200, () => (slept = true)),
    computerControl(),
    { done: Promise.resolve(), takeNote: () => undefined },
  ).connect(agentSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(hostSide)
  const text = (result: Awaited<ReturnType<Client['callTool']>>) =>
    (result.content as { text: string }[]).map((block) => block.text).join()
  const takeOver = () => {
    const person = new AbortController()
    let held!: () => void
    const holding = new Promise<void>((resolve) => (held = resolve))
    const call = client.callTool(
      { name: CONTROL_TOOL, arguments: {} },
      { signal: person.signal, onprogress: () => held() },
    )
    call.catch(() => {})
    return { person, holding, call }
  }
  const write = (path: string) =>
    client.callTool(
      { name: 'write_file', arguments: { path, content: 'x' } },
      { onprogress: () => (waited = true) },
    )
  let waited = false

  const first = takeOver()
  await first.holding
  expect(
    JSON.parse(text(await client.callTool({ name: INFO_TOOL, arguments: {} }))),
  ).toMatchObject({ control: 'person' })
  // A second take-over is refused.
  expect(text(await takeOver().call)).toMatch(/someone else/i)
  // A read runs, with a note; an action waits.
  expect(
    text(
      await client.callTool({ name: 'read_file', arguments: { path: '.' } }),
    ),
  ).toMatch(/taken over/)
  const action = write('during')
  await wait(300)
  expect(waited).toBe(true)
  // Held control keeps the computer awake.
  expect(slept).toBe(false)
  first.person.abort()
  const result = await action
  expect(result.isError).toBe(true)
  expect(result._meta?.[PERSON_USED]).toBe(true)
  expect(text(result)).toMatch(/didn't run/)
  expect(existsSync(join(home, 'during'))).toBe(false)

  // A take-over between calls: the next action doesn't run, and says why;
  // the one after runs.
  const second = takeOver()
  await second.holding
  second.person.abort()
  await wait(10)
  expect(
    JSON.parse(text(await client.callTool({ name: INFO_TOOL, arguments: {} }))),
  ).toMatchObject({ control: 'returned' })
  const after = await write('after')
  expect(text(after)).toMatch(/used your computer/)
  expect(after._meta?.[PERSON_USED]).toBe(true)
  expect(
    JSON.parse(text(await client.callTool({ name: INFO_TOOL, arguments: {} }))),
  ).toMatchObject({ control: 'familiar' })
  expect(existsSync(join(home, 'after'))).toBe(false)
  await write('after')
  expect(existsSync(join(home, 'after'))).toBe(true)
})

test('a take-over waits for calls on the display already running, and no action starts meanwhile', async () => {
  const control = computerControl()
  const never = new AbortController().signal
  let finish!: (value: string) => void
  // A look counts too: a browser read may be starting the browser.
  const looking = control.run(
    { tool: 'browser_snapshot' },
    { reads: true, display: true, private: true },
    never,
    () => {},
    () => new Promise<string>((resolve) => (finish = resolve)),
  )
  const person = new AbortController()
  let held = false
  void control.hold(person.signal, () => (held = true))
  await wait(10)
  expect(held).toBe(false)
  // Asked for, so a new action waits rather than running.
  let waiting = false
  const typing = control.run(
    { tool: 'screen_type' },
    { reads: false, display: true, private: false },
    never,
    () => (waiting = true),
    async () => 'typed',
  )
  expect(waiting).toBe(true)
  finish('page')
  expect(await looking).toEqual({ ran: true, value: 'page' })
  await wait(0)
  expect(held).toBe(true)
  person.abort()
  expect((await typing).ran).toBe(false)
})

test('calls on the display run one at a time, and a take-over or a stop lets none queued start', async () => {
  const control = computerControl()
  const never = new AbortController().signal
  const ran: string[] = []
  const running = new Map<string, () => void>()
  const call = (tool: string, reads: boolean, signal = never) =>
    control.run(
      { tool },
      { reads, display: true, private: true },
      signal,
      () => {},
      () => {
        ran.push(tool)
        return new Promise<void>((resolve) => running.set(tool, resolve))
      },
    )
  const stopped = new AbortController()
  const first = call('first', false)
  const cancelled = call('cancelled', false, stopped.signal)
  const action = call('action', false)
  const look = call('look', true)
  stopped.abort()
  await expect(cancelled).rejects.toThrow()

  const person = new AbortController()
  let held = false
  void control.hold(person.signal, () => (held = true))
  await wait(10)
  expect({ held, ran }).toEqual({ held: false, ran: ['first'] })
  running.get('first')!()
  await first
  await wait(10)
  expect({ held, ran }).toEqual({ held: true, ran: ['first'] })

  // The look waited for the hand back; actions asked for before it never run.
  const meanwhile = call('meanwhile', false)
  person.abort()
  expect(await action).toMatchObject({ ran: false })
  await vi.waitFor(() => running.get('look')!())
  expect(await look).toMatchObject({ ran: true })
  expect(await meanwhile).toMatchObject({ ran: false })
  expect(ran).toEqual(['first', 'look'])
})

test('the agent exports only regular files, never waiting on a pipe, and nothing past the end', async () => {
  const home = mkdtempSync(join(tmpdir(), 'familiar-export-'))
  writeFileSync(join(home, 'part'), 'G28')
  execFileSync('mkfifo', [join(home, 'pipe')])
  const [agentSide, hostSide] = InMemoryTransport.createLinkedPair()
  await computerServer(
    {} as Browser,
    home,
    activity(undefined, () => {}),
    computerControl(),
    { done: Promise.resolve(), takeNote: () => undefined },
  ).connect(agentSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(hostSide)
  const read = (path: string, offset = 0) =>
    client.callTool({ name: EXPORT_TOOL, arguments: { path, offset } })

  expect(await read('part', 1)).toMatchObject({
    content: [{ resource: { blob: btoa('28') } }],
  })
  expect(await read('part', 3)).toMatchObject({
    content: [{ resource: { blob: '' } }],
  })
  for (const path of ['pipe', '.', 'missing']) {
    expect((await read(path)).isError).toBe(true)
  }
})

test('an import is named only once complete, and replaces nothing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'familiar-import-'))
  const [agentSide, hostSide] = InMemoryTransport.createLinkedPair()
  await computerServer(
    {} as Browser,
    home,
    activity(undefined, () => {}),
    computerControl(),
    { done: Promise.resolve(), takeNote: () => undefined },
  ).connect(agentSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(hostSide)
  const write = (copy: string, offset: number, text: string, done: boolean) =>
    client.callTool({
      name: IMPORT_TOOL,
      arguments: { copy, name: 'part.stl', offset, blob: btoa(text), done },
    })
  const downloads = join(home, 'Downloads')

  for (const path of ['part.stl', 'part-2.stl']) {
    const copy = randomUUID()
    await write(copy, 0, 'sol', false)
    expect(readdirSync(downloads)).toContain(`.import-${copy}.part`)
    // A part sent again, as after a lost answer, changes nothing.
    await write(copy, 3, 'id', false)
    await write(copy, 3, 'id', false)
    expect(await write(copy, 5, '', true)).toMatchObject({
      structuredContent: { path: join(downloads, path) },
    })
    expect(readFileSync(join(downloads, path), 'utf8')).toBe('solid')
  }
  expect(readdirSync(downloads).sort()).toEqual(['part-2.stl', 'part.stl'])
})
