import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { JsonObject } from '@earendil-works/pi-durable'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { expect, test, vi } from 'vitest'
import { JOB_KIND } from '../conversation/message.ts'
import {
  REPLY_KIND,
  schema,
  type FamiliarPlugin,
  type RoomApi,
} from '../index.ts'
import {
  keepNothing,
  scriptedModels,
  type ScriptedRequest,
} from '../models/scripted.ts'
import type { JobData } from '../rooms/log.ts'
import { offeredTools, testHost, type TestHostOptions } from '../testing.ts'
import { defineTool, familiar } from '../tools.ts'

// A job beside its chat: what each hears of the other, that nothing said to
// a job is lost, and that every way a job can end ends it once.

const AIDAN = { id: 'aidan', name: 'aidan' }

const say = (text: string) => fauxAssistantMessage(text)
const call = (name: string, args: JsonObject = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

const START = { title: 'Model the bracket', brief: 'Model a 40 mm bracket.' }

type Respond = (
  request: ScriptedRequest,
  signal?: AbortSignal,
) => AssistantMessage | Promise<AssistantMessage>

/** Works until it's stopped, as a model's request is. */
const endless: Respond = (_request, signal) =>
  new Promise((_resolve, reject) =>
    signal?.addEventListener('abort', () => reject(signal.reason)),
  )

/** Something a test holds up until it says so. */
function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

/** The words a request carries, to tell a job's from its chat's. */
const wordsOf = ({ context }: ScriptedRequest) =>
  JSON.stringify(context.messages.filter(({ role }) => role === 'user'))

/**
 * A Familiar with a computer, whose chat starts a job when told "go" and
 * otherwise echoes, and whose job answers as `job` says.
 */
async function setup(
  job: Respond,
  { chat, ...options }: TestHostOptions & { chat?: Respond } = {},
) {
  const ran: string[] = []
  const requests: { job: ScriptedRequest[]; chat: ScriptedRequest[] } = {
    job: [],
    chat: [],
  }
  const echo: Respond = (request) => {
    switch (request.type) {
      case 'message':
        return request.text === 'go'
          ? call('start_job', START)
          : request.text.startsWith('use ')
            ? call(request.text.slice(4), {})
            : request.text.startsWith('tell ')
              ? call('tell_job', { message: request.text.slice(5) })
              : say(`Heard ${request.text}`)
      case 'tool-result':
        return say(`Then: ${request.output}`)
      case 'job-report':
        return say(`It ${request.outcome}: ${request.text}`)
      default:
        return say('Fine')
    }
  }
  const tool = (name: string, more: object = {}) =>
    defineTool({
      name,
      description: name,
      parameters: schema.obj({}),
      ...more,
      execute: async (_args, _api, context) => {
        const author = await familiar(context).author()
        ran.push(`${name} for ${author?.id}`)
        return { output: [{ type: 'text' as const, text: `${name} ran` }] }
      },
    })
  const plugins: FamiliarPlugin[] = [
    {
      name: 'computer',
      title: 'Computer',
      tools: [
        tool('click', { exclusive: true }),
        tool('look'),
        tool('wipe', {
          exclusive: true,
          annotations: { destructiveHint: true },
        }),
        tool('unlock', { annotations: { destructiveHint: true } }),
      ],
    },
  ]
  const host = await testHost({
    models: scriptedModels((request, signal) => {
      if (request.type === 'memory') {
        return keepNothing(request.call)
      }
      const inJob = wordsOf(request).includes('[Background job ')
      requests[inJob ? 'job' : 'chat'].push(request)
      return (inJob ? job : (chat ?? echo))(request, signal)
    }),
    plugins,
    ...options,
  })
  let sent = 0
  return {
    ...host,
    ran,
    requests,
    post: (text: string, room: RoomApi = host.dm()) =>
      room.post({ author: AIDAN, text, requestId: `m${++sent}` }),
    /** Posts `text` and returns what the Familiar said back. */
    ask: async (text: string, room: RoomApi = host.dm()) => {
      const entry = await room.post({
        author: AIDAN,
        text,
        requestId: `m${++sent}`,
      })
      const [reply] = await room.replies(entry)
      return wordsIn(reply!.messages)
    },
  }
}

const wordsIn = (messages: readonly { role: string; content: unknown }[]) =>
  messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(({ content }) => content as { type: string; text?: string }[])
    .flatMap(({ type, text }) => (type === 'text' ? [text] : []))
    .join('\n')

type Host = Awaited<ReturnType<typeof setup>>

const entriesIn = async (room: RoomApi) =>
  (await room.history({ order: 'ascending' }, 200)).items

/** The reports in `room`, once there are any. */
const reportsIn = (room: RoomApi) =>
  vi.waitFor(async () => {
    const reports = (await entriesIn(room)).filter(
      ({ kind }) => kind === JOB_KIND,
    )
    expect(reports).not.toEqual([])
    return reports.map(({ id, data }) => ({
      id,
      ...(data as unknown as JobData),
    }))
  })

/** What the Familiar told people of its one job's report. */
async function toldOf(room: RoomApi) {
  const [report] = await reportsIn(room)
  const [reply] = await room.replies(report!.id)
  return wordsIn(reply!.messages)
}

/** `room`'s jobs, once `ready`. */
async function jobsIn(
  room: RoomApi,
  ready: (
    jobs: Awaited<ReturnType<RoomApi['watchJobs']>>['value'][string][],
  ) => void,
) {
  const watch = await room.watchJobs()
  watch.start(async () => {})
  try {
    return await vi.waitFor(() => {
      const jobs = Object.values(watch.value)
      ready(jobs)
      return jobs
    })
  } finally {
    await watch.stop()
  }
}

const noJobs = (host: Host) =>
  jobsIn(host.dm(), (jobs) => expect(jobs).toEqual([]))

test('the chat goes on while a job runs, and hears only its report', async () => {
  const working = gate()
  const host = await setup(async (request) => {
    if (request.type === 'job') {
      return call('click')
    }
    await working.opened
    return say('Bracket saved as bracket.stl')
  })
  expect(await host.ask('go')).toContain('Started')
  expect(await host.ask('hello')).toBe('Heard hello')

  const [job] = await jobsIn(host.dm(), (jobs) => expect(jobs).toHaveLength(1))
  expect(job).toMatchObject({ title: START.title, status: 'running' })
  const [listed] = await host.workspace().rooms.list('aidan')
  expect(listed!.jobs).toEqual([
    { familiar: host.familiar().id, status: 'running' },
  ])

  working.open()
  expect(await toldOf(host.dm())).toBe(
    'It finished: Bracket saved as bracket.stl',
  )
  await noJobs(host)
  // Its tools acted for whoever asked for it.
  expect(host.ran).toEqual(['click for aidan'])

  // Nothing of the job's own work reached the chat, nor the chat the job.
  expect(await host.ask('and now')).toBe('Heard and now')
  const chat = JSON.stringify(host.requests.chat.at(-1)!.context)
  expect(chat).toContain('Bracket saved as bracket.stl')
  expect(chat).not.toContain('click ran')
  expect(wordsOf(host.requests.job.at(-1)!)).not.toContain('hello')
  // It can't start more work, or speak in rooms.
  const offered = offeredTools(host.requests.job[0]!.context)
  expect(offered).toEqual(expect.arrayContaining(['click', 'recall']))
  expect(offered).not.toEqual(expect.arrayContaining(['start_job']))
  expect(offered).not.toEqual(expect.arrayContaining(['schedule']))
  expect(offered).not.toEqual(expect.arrayContaining(['stay_quiet']))
})

test('a second job starts from nothing, once the first has ended', async () => {
  const first = gate()
  let jobs = 0
  const host = await setup(async () => {
    if (++jobs === 1) {
      await first.opened
    }
    return say(`Job ${jobs} done`)
  })
  await host.ask('go')
  expect(await host.ask('go')).toContain("You're already doing")
  first.open()
  await reportsIn(host.dm())
  await noJobs(host)
  await host.ask('go')
  await vi.waitFor(async () =>
    expect((await reportsIn(host.dm())).map(({ text }) => text)).toEqual([
      'Job 1 done',
      'Job 2 done',
    ]),
  )
  expect(JSON.stringify(host.requests.job[1]!.context)).not.toContain(
    'Job 1 done',
  )
})

test('a change reaches a job midway', async () => {
  const working = gate()
  const host = await setup(async (request) => {
    if (request.type === 'job' && request.text === START.brief) {
      await working.opened
      return call('click')
    }
    return say(
      wordsOf(request).includes('Make it thicker') ? 'Thicker' : 'As briefed',
    )
  })
  await host.ask('go')
  expect(await host.ask('tell Make it thicker')).toContain('Passed on')
  working.open()
  expect(await toldOf(host.dm())).toBe('It finished: Thicker')
})

test('a change that lands as a job finishes is still done', async () => {
  const answering = gate()
  const host = await setup(async (request) => {
    if (request.type === 'job' && request.text === START.brief) {
      // Its last answer, on its way as the change arrives.
      await answering.opened
      return say('As briefed')
    }
    return say('Thicker')
  })
  await host.ask('go')
  expect(await host.ask('tell Make it thicker')).toContain('Passed on')
  answering.open()
  expect(await toldOf(host.dm())).toBe('It finished: Thicker')
  expect(await reportsIn(host.dm())).toHaveLength(1)
  await noJobs(host)
  expect(await host.ask('tell Too late')).toContain('no background job')
})

test("a job has exclusive tools to itself, and the chat's calls ask no one", async () => {
  const working = gate()
  const host = await setup(async (request) => {
    if (request.type === 'job') {
      await working.opened
      return call('click')
    }
    return say('Done')
  })
  await host.ask('go')
  expect(await host.ask('use click')).toContain('has this to itself')
  // It would otherwise wait for approval.
  expect(await host.ask('use wipe')).toContain('has this to itself')
  expect(await host.ask('use look')).toContain('look ran')
  expect(host.ran).toEqual(['look for aidan'])
  working.open()
  await toldOf(host.dm())
  expect(await host.ask('use click')).toContain('click ran')
})

test('a job out of steps reports what it has, with no more tools', async () => {
  const host = await setup(
    (request) =>
      request.type === 'tool-result' && request.isError
        ? say('Half done, saved in draft.stl')
        : call('click'),
    { maxJobSteps: 2 },
  )
  await host.ask('go')
  expect(await toldOf(host.dm())).toBe(
    'It limited: Half done, saved in draft.stl',
  )
  expect(host.ran).toHaveLength(2)
  await noJobs(host)
})

test('a job whose model fails says so', async () => {
  const host = await setup(() =>
    fauxAssistantMessage('', {
      stopReason: 'error',
      errorMessage: 'no credit left',
    }),
  )
  await host.ask('go')
  expect(await toldOf(host.dm())).toContain('no credit left')
  await noJobs(host)
})

test("stopping a job leaves a line and no turn; the room's Stop leaves the job", async () => {
  const host = await setup(endless)
  await host.ask('go')
  await host.dm().stop()
  const [job] = await jobsIn(host.dm(), (jobs) => expect(jobs).toHaveLength(1))
  const asked = host.requests.chat.length
  await host.dm().stopJob(job!.id)
  await host.dm().stopJob(job!.id)
  const [report] = await reportsIn(host.dm())
  expect(report!.outcome).toBe('stopped')
  expect(await host.dm().replies(report!.id)).toEqual([])
  expect(host.requests.chat).toHaveLength(asked)
  await noJobs(host)
  // Told of it next time.
  await host.ask('hello')
  expect(wordsOf(host.requests.chat.at(-1)!)).toContain(
    'Your background job was stopped',
  )
})

test("a job's approval outlives messages and a restart, then it reports once", async () => {
  const host = await setup((request) =>
    request.type === 'job'
      ? call('unlock')
      : say(request.type === 'tool-result' ? request.output : 'Lost'),
  )
  await host.ask('go')
  const waiting = () =>
    jobsIn(host.dm(), ([job]) => expect(job?.status).toBe('asking'))
  const [job] = await waiting()
  expect(job!.questions).toMatchObject([{ kind: 'tool', tool: 'unlock' }])
  expect(await host.ask('hello')).toBe('Heard hello')
  await waiting()

  await host.reopen()
  const [after] = await waiting()
  const [question] = after!.questions!
  await host
    .workspace()
    .questions.answer(question!.familiar, question!.id, { action: 'accept' })
  expect(await toldOf(host.dm())).toBe('It finished: unlock ran')
  expect(host.ran).toEqual(['unlock for aidan'])
  await host.reopen()
  await noJobs(host)
  expect(await reportsIn(host.dm())).toHaveLength(1)
})

test("only a person's message starts a job, never a report", async () => {
  const host = await setup(() => say('Done'), {
    chat: (request) =>
      request.type === 'tool-result'
        ? say(request.output)
        : call('start_job', START),
  })
  await host.ask('anything')
  expect(await toldOf(host.dm())).toContain("Only a person's message")
  expect(await reportsIn(host.dm())).toHaveLength(1)
})

test('a job stays in its room, for the one who asked', async () => {
  const host = await setup(endless)
  const { rooms, familiars } = host.workspace()
  const other = await familiars.create({ name: 'Other' })
  const id = await rooms.create({
    name: 'workshop',
    familiars: [host.familiar().id, other.id],
  })
  const workshop = (await rooms.get(id))!
  await host.ask('go', workshop)
  expect(await host.ask('tell Thicker')).toContain('another room')
  const sam = await workshop.post({
    author: { id: 'sam', name: 'Sam' },
    text: 'tell Thinner',
    requestId: 'sam',
  })
  const replies = await workshop.replies(sam)
  expect(JSON.stringify(replies)).toContain('Only aidan can change this job')
  await noJobs(host)

  // Leaving the room ends what it was doing for it.
  await rooms.update(id, { familiars: [other.id] })
  expect((await reportsIn(workshop))[0]!.outcome).toBe('stopped')
})

test('removing a Familiar ends its job without a word', async () => {
  const host = await setup(endless)
  await host.ask('go')
  await host.workspace().familiars.remove(host.familiar().id)
  await noJobs(host)
  const kinds = (await entriesIn(host.dm())).map(({ kind }) => kind)
  expect(kinds).toContain(REPLY_KIND)
  expect(kinds).not.toContain(JOB_KIND)
})

test('a job loses a tool its Familiar loses', async () => {
  const working = gate()
  const host = await setup(async (request) => {
    if (request.type === 'job') {
      return call('look')
    }
    await working.opened
    return request.type === 'tool-result' && request.isError
      ? say('It went')
      : call('click')
  })
  await host.ask('go')
  await vi.waitFor(() => expect(host.ran).toHaveLength(1))
  await host.familiar().setCapabilities({ plugins: [] })
  working.open()
  expect(await toldOf(host.dm())).toContain('It went')
  expect(host.ran).toEqual(['look for aidan'])
})
