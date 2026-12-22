import { DurableObject } from 'cloudflare:workers'
import { createInlineCodemodeSandbox } from '@earendil-works/pi-codemode/cloudflare'
import {
  definePlugin,
  upgradeWebSocket as pluginWebSocket,
  type Notification,
  type PluginEnv,
} from '@familiar-ai/core'
import { createHttpApi } from '@familiar-ai/core/http'
import { openaiProvider } from '@familiar-ai/core/models/openai'
import {
  Server,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import {
  durableSecretStore,
  DurableWorkspace,
  upgradeWebSocket,
  WorkspaceTerminated,
} from '../src/index.ts'
import { registerSignIn } from '../src/sign-in.ts'
import { MCP_TOKEN, testModels } from './model.ts'

// The Worker the workerd tests run: one DurableWorkspace per name, with one
// Familiar on a scripted model, reached without auth because only the tests
// can reach it.

/**
 * Every timer waiting in this process, by its delay: workerd has no such
 * list, and a waiting timer keeps a deployed object from sleeping.
 */
const timers = new Map<unknown, number>()
const { setTimeout, setInterval, clearTimeout } = globalThis
Object.assign(globalThis, {
  setTimeout: (
    fire: (...args: unknown[]) => void,
    ms = 0,
    ...args: unknown[]
  ) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fire(...args)
    }, ms)
    timers.set(timer, ms)
    return timer
  },
  setInterval: (fire: () => void, ms = 0) => {
    const timer = setInterval(fire, ms)
    timers.set(timer, ms)
    return timer
  },
  clearTimeout: (timer: number) => {
    timers.delete(timer)
    clearTimeout(timer)
  },
  clearInterval: (timer: number) => {
    timers.delete(timer)
    clearTimeout(timer)
  },
})

type Env = {
  BOTS: DurableObjectNamespace<Bot>
  OUTBOX: DurableObjectNamespace<Outbox>
  TIME_ZONE: string
  HEARTBEAT_MS: string
  SECRETS_KEY: string
}

registerSignIn()

/** A socket that speaks first, as a computer's screen does, then echoes. */
const sockets = definePlugin({
  name: 'sockets',
  title: 'Sockets',
  tools: [],
  routes: new Hono<PluginEnv>().get(
    '/echo',
    pluginWebSocket(() => ({
      onOpen: (_event, ws) => ws.send('opened'),
      onMessage: ({ data }, ws) =>
        ws.send(data instanceof ArrayBuffer ? 'binary' : 'text'),
    })),
  ),
})

/** An MCP server with one tool, for the bots to reach over HTTP with a token. */
async function mcpServer(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${MCP_TOKEN}`) {
    return new Response(null, { status: 401 })
  }
  const server = new Server(
    { name: 'test', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [{ name: 'greet', inputSchema: { type: 'object' } }],
  }))
  server.setRequestHandler('tools/call', () => ({
    content: [{ type: 'text', text: 'Hello from MCP.' }],
  }))
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}

/** The bot on OpenAI, which its owner signs in to; the rest are scripted. */
const SIGN_IN = 'sign-in'

export class Bot extends DurableObject<Env> {
  /** Changes whenever the object restarts. */
  readonly instance = crypto.randomUUID()
  readonly outbox = this.env.OUTBOX.get(
    this.env.OUTBOX.idFromName(this.ctx.id.toString()),
  )
  readonly workspace = new DurableWorkspace(this.ctx, {
    workspace: async () => {
      await this.outbox.addStart(this.instance)
      const models = testModels()
      const openai = openaiProvider()
      models.setProvider(openai)
      return {
        models,
        ...(this.ctx.id.name === SIGN_IN
          ? {
              chatModel: {
                provider: 'openai',
                modelId: openai.getModels()[0].id,
              },
              account: {
                provider: 'openai',
                login: { getDeviceId: () => crypto.randomUUID() },
              },
            }
          : { chatModel: { provider: 'faux', modelId: 'faux-1' } }),
        plugins: [sockets],
        secrets: durableSecretStore(this.ctx.storage, this.env.SECRETS_KEY),
        timeZone: this.env.TIME_ZONE,
        // Scripts run on the object's own thread: the simplest sandbox.
        codemodeSandbox: createInlineCodemodeSandbox(),
        notify: (notification) => this.outbox.add(notification),
      }
    },
    // Its one Familiar, made on first open; the tests talk in the owner's DM.
    setup: async (workspace) => {
      if (!(await workspace.familiars.list()).length) {
        await workspace.familiars.create({ name: 'Bot' })
      }
    },
    heartbeatMs: Number(this.env.HEARTBEAT_MS),
  })

  override async fetch(request: Request) {
    try {
      return await this.workspace.use((workspace) =>
        createHttpApi(workspace, {
          allow: () => true,
          authenticate: () => ({ id: 'owner', name: 'owner' }),
          upgradeWebSocket,
        }).fetch(request),
      )
    } catch (error) {
      if (error instanceof WorkspaceTerminated) {
        return Response.json({ error: 'terminated' }, { status: 410 })
      }
      throw error
    }
  }

  override alarm() {
    return this.workspace.alarm()
  }

  terminate() {
    return this.workspace.terminate()
  }

  async status() {
    return { alarm: await this.ctx.storage.getAlarm(), instance: this.instance }
  }
}

/** Notifications and starts, kept apart from the bot so reading them never wakes it. */
export class Outbox extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS sent (body TEXT)')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS starts (instance TEXT)')
  }

  add({ body }: Notification) {
    this.ctx.storage.sql.exec('INSERT INTO sent (body) VALUES (?)', body)
  }

  list() {
    return this.ctx.storage.sql
      .exec<{ body: string }>('SELECT body FROM sent ORDER BY rowid')
      .toArray()
      .map(({ body }) => body)
  }

  addStart(instance: string) {
    this.ctx.storage.sql.exec(
      'INSERT INTO starts (instance) VALUES (?)',
      instance,
    )
  }

  /** Every instance of the bot that has started, oldest first. */
  starts() {
    return this.ctx.storage.sql
      .exec<{ instance: string }>('SELECT instance FROM starts ORDER BY rowid')
      .toArray()
      .map(({ instance }) => instance)
  }
}

export default {
  async fetch(request, env) {
    const [, name, ...rest] = new URL(request.url).pathname.split('/')
    if (name === 'mcp') {
      return mcpServer(request)
    }
    if (name === 'timers') {
      return Response.json([...timers.values()])
    }
    const id = env.BOTS.idFromName(name)
    const bot = env.BOTS.get(id)
    switch (rest.join('/')) {
      case 'status':
        return Response.json(await bot.status())
      case 'terminate':
        await bot.terminate()
        return new Response(null, { status: 204 })
      case 'notifications':
        return Response.json(
          await env.OUTBOX.get(env.OUTBOX.idFromName(id.toString())).list(),
        )
      case 'starts':
        return Response.json(
          await env.OUTBOX.get(env.OUTBOX.idFromName(id.toString())).starts(),
        )
      default: {
        // `/<name>/api/...` is Familiar's own HTTP API.
        const url = new URL(request.url)
        url.pathname = `/${rest.slice(1).join('/')}`
        return bot.fetch(new Request(url, request))
      }
    }
  },
} satisfies ExportedHandler<Env>
