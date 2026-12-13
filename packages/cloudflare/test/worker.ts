import { DurableObject } from 'cloudflare:workers'
import { createInlineCodemodeSandbox } from '@earendil-works/pi-codemode/cloudflare'
import type { Notification } from '@familiar-ai/core'
import { createHttpApi } from '@familiar-ai/core/http'
import { DurableWorkspace, WorkspaceTerminated } from '../src/index.ts'
import { testModels } from './model.ts'

// The Worker the workerd tests run: one DurableWorkspace per name, with one
// Familiar on a scripted model, reached without auth because only the tests
// can reach it.

type Env = {
  BOTS: DurableObjectNamespace<Bot>
  OUTBOX: DurableObjectNamespace<Outbox>
  TIME_ZONE: string
  HEARTBEAT_MS: string
}

export class Bot extends DurableObject<Env> {
  /** Changes whenever the object restarts. */
  readonly instance = crypto.randomUUID()
  readonly outbox = this.env.OUTBOX.get(
    this.env.OUTBOX.idFromName(this.ctx.id.toString()),
  )
  readonly workspace = new DurableWorkspace(this.ctx, {
    workspace: async () => {
      await this.outbox.addStart(this.instance)
      return {
        models: testModels(),
        chatModel: { provider: 'faux', modelId: 'faux-1' },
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
