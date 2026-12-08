import { expect, test, vi } from 'vitest'
import { voiceRoutes, type VoiceOptions } from './voice.ts'
import { familiarVoices } from './familiar-voices.ts'
import { memoryVoiceSettings, type VoiceSetting } from './voice-setting.ts'

const openrouter: VoiceSetting = {
  on: true,
  service: 'openrouter',
  server: {},
}

function setup(
  setting: VoiceSetting = {
    on: true,
    service: 'server',
    server: { url: 'http://127.0.0.1:4330', token: 'secret' },
  },
  key: string | null = 'sk-or-key',
) {
  type Answer = (url: URL, init: RequestInit) => Response
  let answer: Answer = () => new Response('audio')
  const fetch = vi.fn((url: URL, init: RequestInit) =>
    Promise.resolve(answer(url, init)),
  )
  const settings = memoryVoiceSettings(setting)
  const voices = familiarVoices()
  const app = voiceRoutes({
    settings,
    voices,
    models: {
      getAuth: async () => (key ? { auth: { apiKey: key } } : undefined),
    } as unknown as VoiceOptions['models'],
    workspace: {
      familiars: {
        list: async () => [
          { id: 1, name: 'Bramble' },
          { id: 2, name: 'Bramble' },
        ],
      },
    } as unknown as VoiceOptions['workspace'],
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
  const answerWith = (next: Answer) => (answer = next)
  return { app, fetch, settings, voices, answerWith }
}

const recording = () => {
  const body = new FormData()
  body.set('file', new File(['audio'], 'recording', { type: 'audio/webm' }))
  return { method: 'POST', body }
}

const sent = (fetch: ReturnType<typeof setup>['fetch'], call = 0) => {
  const [url, init] = fetch.mock.calls[call]!
  return { url: String(url), headers: new Headers(init.headers), init }
}

test('dictation goes to your own service with its token and the Familiars’ names', async () => {
  const { app, fetch, answerWith } = setup()
  answerWith(() => Response.json({ text: ' Hello Bramble ' }))
  const response = await app.request('/transcriptions', recording())
  expect(await response.json()).toEqual({ text: 'Hello Bramble' })
  const { url, headers, init } = sent(fetch)
  expect(url).toBe('http://127.0.0.1:4330/v1/audio/transcriptions')
  expect(headers.get('authorization')).toBe('Bearer secret')
  const body = init.body as FormData
  expect(body.getAll('keyterms')).toEqual(['Bramble'])
  // Its own service chooses its own model.
  expect(body.has('model')).toBe(false)
})

test('OpenRouter uses the key saved for its models, with xAI’s', async () => {
  const { app, fetch, answerWith } = setup(openrouter)
  answerWith(() => Response.json({ text: 'Hi', usage: {} }))
  expect(
    await (await app.request('/transcriptions', recording())).json(),
  ).toEqual({ text: 'Hi' })
  const { url, headers, init } = sent(fetch)
  expect(url).toBe('https://openrouter.ai/api/v1/audio/transcriptions')
  expect(headers.get('authorization')).toBe('Bearer sk-or-key')
  expect((init.body as FormData).get('model')).toBe('x-ai/grok-stt-2.0')
})

test('says why voice is unavailable, asking no one', async () => {
  for (const [setting, key, problem] of [
    [{ ...openrouter, on: false }, 'sk-or-key', 'Voice is off.'],
    [openrouter, null, 'Add an OpenRouter key in Providers.'],
    [{ ...openrouter, service: 'server' }, null, "Add your service's address."],
  ] as const) {
    const { app, fetch } = setup(setting, key)
    expect(await (await app.request('/')).json()).toMatchObject({
      ready: false,
      problem,
    })
    const response = await app.request('/transcriptions', recording())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: problem })
    expect(fetch).not.toHaveBeenCalled()
  }
})

test('a refused token is the owner’s to fix; other refusals pass on', async () => {
  const { app, answerWith } = setup()
  answerWith(() => Response.json({}, { status: 401 }))
  const refused = await app.request('/transcriptions', recording())
  expect(refused.status).toBe(502)
  expect(await refused.json()).toEqual({
    error: "The voice service refused Familiar's token.",
  })

  answerWith(() =>
    Response.json({ error: { message: 'Too quiet' } }, { status: 400 }),
  )
  expect(
    await (await app.request('/transcriptions', recording())).json(),
  ).toEqual({ error: 'Too quiet' })
})

test('each service keeps its details while another is chosen or voice is off', async () => {
  const { app, settings } = setup()
  const put = (body: unknown) =>
    app.request('/', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const server = { url: 'http://127.0.0.1:4330', token: 'secret' }

  // Off, then OpenRouter, then back: the address and token are still there.
  await put({ on: false, service: 'server' })
  await put({ on: true, service: 'openrouter' })
  expect(settings.get().setting).toEqual({
    on: true,
    service: 'openrouter',
    server: server,
  })
  const back = await put({ on: true, service: 'server' })
  expect(await back.json()).toMatchObject({
    setting: {
      on: true,
      service: 'server',
      server: { url: server.url, hasToken: true },
    },
    ready: true,
  })
  expect(JSON.stringify(await (await app.request('/')).json())).not.toContain(
    'secret',
  )

  // A new address keeps the token; `null` removes it.
  await put({ on: true, service: 'server', server: { url: 'http://box:4330' } })
  expect(settings.get().setting.server).toEqual({
    url: 'http://box:4330',
    token: 'secret',
  })
  await put({
    on: true,
    service: 'server',
    server: { url: 'http://box:4330', token: null },
  })
  expect(settings.get().setting.server).toEqual({ url: 'http://box:4330' })

  expect(
    (await put({ on: true, service: 'server', server: { url: 'ftp://box' } }))
      .status,
  ).toBe(400)
})

test('the test speaks, then hears what it said', async () => {
  const { app, fetch, answerWith } = setup()
  answerWith((url) =>
    url.pathname.endsWith('/speech')
      ? new Response('mp3')
      : Response.json({ text: 'This is a voice test.' }),
  )
  const response = await app.request('/test', { method: 'POST' })
  expect(await response.json()).toEqual({ heard: 'This is a voice test.' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

const speech = (body: object) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

test('a Familiar speaks in its own voice, and a voice can be tried', async () => {
  const { app, fetch } = setup()
  const put = await app.request('/familiars/1', {
    ...speech({ voice: 'luna' }),
    method: 'PUT',
  })
  expect(await put.json()).toEqual({ voice: 'luna' })

  const spoken = await app.request(
    '/speech',
    speech({ text: 'Hi', familiar: 1 }),
  )
  expect(spoken.headers.get('content-type')).toBe('audio/mpeg')
  expect(await spoken.text()).toBe('audio')
  expect(JSON.parse(sent(fetch).init.body as string)).toEqual({
    input: 'Hi',
    voice: 'luna',
    response_format: 'mp3',
  })

  // One without a voice, and a sample, as the service gets them.
  await app.request('/speech', speech({ text: 'Hi', familiar: 2 }))
  expect(JSON.parse(sent(fetch, 1).init.body as string)).not.toHaveProperty(
    'voice',
  )
  await app.request('/speech', speech({ text: 'Hi', voice: 'rex' }))
  expect(JSON.parse(sent(fetch, 2).init.body as string).voice).toBe('rex')

  // Raw samples, for players that can't decode MP3.
  const raw = await app.request(
    '/speech',
    speech({ text: 'Hi', familiar: 1, format: 'pcm' }),
  )
  expect(raw.headers.get('content-type')).toBe('audio/pcm;rate=24000')
  expect(JSON.parse(sent(fetch, 3).init.body as string).response_format).toBe(
    'pcm',
  )
  const bad = await app.request(
    '/speech',
    speech({ text: 'Hi', format: 'ogg' }),
  )
  expect(bad.status).toBe(400)
})

test('voices come from the service, or none where it lists none', async () => {
  const { app, fetch, answerWith } = setup()
  answerWith(() => Response.json([{ id: 'luna', name: 'Luna' }, { id: 'x' }]))
  expect(await (await app.request('/voices')).json()).toEqual([
    { id: 'luna', name: 'Luna' },
    { id: 'x', name: 'x' },
  ])
  expect(sent(fetch).url).toBe('http://127.0.0.1:4330/v1/audio/voices')
  expect(sent(fetch).init.method).toBe('GET')

  answerWith(() => new Response('Not Found', { status: 404 }))
  expect(await (await app.request('/voices')).json()).toEqual([])
})
