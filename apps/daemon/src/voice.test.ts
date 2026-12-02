import { REPLY_KIND } from '@familiar-ai/core'
import { expect, test, vi } from 'vitest'
import { voiceRoutes, type VoiceOptions } from './voice.ts'
import { memoryVoiceSettings, type VoiceSetting } from './voice-setting.ts'

const assistant = (text: string) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
})

const reply = (id: number, texts: string[], outcome = 'answered') => ({
  id,
  kind: REPLY_KIND,
  data: { outcome, messages: texts.map(assistant) },
})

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
  const history = vi.fn(async () => ({
    items: [
      reply(4, ['Let me look.', '**Plant** it in autumn.']),
      { id: 5, kind: 'familiar.message', data: {} },
      reply(6, ['Hmm.'], 'quiet'),
    ],
  }))
  const settings = memoryVoiceSettings(setting)
  const app = voiceRoutes({
    settings,
    models: {
      getAuth: async () => (key ? { auth: { apiKey: key } } : undefined),
    } as unknown as VoiceOptions['models'],
    workspace: {
      familiars: {
        list: async () => [{ name: 'Bramble' }, { name: 'Bramble' }],
      },
      rooms: {
        get: async (room: number) => (room === 1 ? { history } : undefined),
      },
    } as unknown as VoiceOptions['workspace'],
    person: 'owner',
    fetch: fetch as unknown as typeof globalThis.fetch,
  })
  const answerWith = (next: Answer) => (answer = next)
  return { app, fetch, history, settings, answerWith }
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

test('reads a run of replies aloud, as words, streamed', async () => {
  const { app, fetch, history } = setup(openrouter)
  const response = await app.request('/rooms/1/speech?from=4&to=6')
  expect(response.headers.get('content-type')).toBe('audio/mpeg')
  expect(await response.text()).toBe('audio')
  expect(history).toHaveBeenCalledWith(
    { minEntryId: 4, maxEntryId: 6, order: 'ascending' },
    50,
  )
  const { url, init } = sent(fetch)
  expect(url).toBe('https://openrouter.ai/api/v1/audio/speech')
  expect(JSON.parse(init.body as string)).toEqual({
    model: 'x-ai/grok-voice-tts-1.0',
    voice: 'eve',
    // The quiet reply isn't read, nor the marks around words.
    input: 'Let me look.\n\nPlant it in autumn.',
    response_format: 'mp3',
  })
})

test('Safari’s first look at the audio makes no speech', async () => {
  const { app, fetch } = setup()
  const response = await app.request('/rooms/1/speech?from=4&to=6', {
    headers: { range: 'bytes=0-1' },
  })
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe('bytes 0-1/*')
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([
    0xff, 0xf3,
  ])
  expect(fetch).not.toHaveBeenCalled()
})

test('reads only rooms the person is in', async () => {
  const { app, fetch } = setup()
  expect((await app.request('/rooms/2/speech?from=4&to=6')).status).toBe(404)
  expect((await app.request('/rooms/1/speech?from=x&to=6')).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})

test('each service keeps its details while another is chosen or voice is off', async () => {
  const { app, settings } = setup()
  const put = (body: unknown) =>
    app.request('/', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const lipservice = { url: 'http://127.0.0.1:4330', token: 'secret' }

  // Off, then OpenRouter, then back: the address and token are still there.
  await put({ on: false, service: 'server' })
  await put({ on: true, service: 'openrouter' })
  expect(settings.get().setting).toEqual({
    on: true,
    service: 'openrouter',
    server: lipservice,
  })
  const back = await put({ on: true, service: 'server' })
  expect(await back.json()).toMatchObject({
    setting: {
      on: true,
      service: 'server',
      server: { url: lipservice.url, hasToken: true },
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
