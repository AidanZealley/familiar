import { DurableObject } from 'cloudflare:workers'
import { createInlineCodemodeSandbox } from '@earendil-works/pi-codemode/cloudflare'
import {
  DurableWorkspace,
  upgradeWebSocket,
  WorkspaceTerminated,
} from '@familiar-ai/cloudflare'
import { createCloudflarePhotonImages } from '@familiar-ai/cloudflare/images'
import { createHttpApi } from '@familiar-ai/core/http'
import type { Env } from './env.ts'
import { ECHO_MODEL, echoModels } from './model.ts'

/**
 * One workspace per name, each in its own Durable Object and storage, with
 * one Familiar the owner talks to in their DM.
 */
export class Bot extends DurableObject<Env> {
  readonly workspace = new DurableWorkspace(this.ctx, {
    // Called each time the object opens, including after eviction.
    workspace: () => ({
      models: echoModels(),
      chatModel: ECHO_MODEL.model,
      modelChoices: [ECHO_MODEL],
      timeZone: this.env.TIME_ZONE,
      // Photon runs on the object's own thread, in its 128 MB: a lower cap
      // than the daemon's keeps decoding within it.
      images: {
        processor: createCloudflarePhotonImages(),
        maxPixels: 16_000_000,
      },
      // Code mode's scripts run on the object's own thread too.
      codemodeSandbox: createInlineCodemodeSandbox(),
      // A real host delivers these, such as by Web Push or email.
      notify: async (notification) => console.log(notification),
    }),
    // Its Familiar, made the first time the object opens.
    setup: async (workspace) => {
      if (!(await workspace.familiars.list()).length) {
        await workspace.familiars.create({ name: 'Echo' })
      }
    },
  })

  override async fetch(request: Request): Promise<Response> {
    try {
      return await this.workspace.use((workspace) =>
        // The Worker authenticated the request; only it can reach this object.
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
}
