---
title: Host on Cloudflare
description: Run one Familiar workspace in a SQLite-backed Cloudflare Durable Object.
---

`@familiar-ai/cloudflare` runs one workspace inside one Durable Object. It owns the object's SQLite storage, its alarm and recovery after the object is evicted.

```sh
npm install @familiar-ai/core @familiar-ai/cloudflare @earendil-works/pi-codemode hono@4
```

## The Durable Object

Construct `DurableWorkspace` with a factory for the workspace's options, and forward the object's alarm to it:

```ts
import { DurableObject } from 'cloudflare:workers'
import { createInlineCodemodeSandbox } from '@earendil-works/pi-codemode/cloudflare'
import { DurableWorkspace } from '@familiar-ai/cloudflare'
import { fauxAssistantMessage } from '@familiar-ai/core/models/faux'
import { scriptedModels } from '@familiar-ai/core/models/scripted'

export class Bot extends DurableObject {
  readonly workspace = new DurableWorkspace(this.ctx, {
    workspace: () => ({
      models: scriptedModels(() =>
        fauxAssistantMessage('Hello from a Worker.'),
      ),
      chatModel: { provider: 'faux', modelId: 'faux-1' },
      timeZone: 'Europe/London',
      // Runs code mode's scripts on the object's thread.
      codemodeSandbox: createInlineCodemodeSandbox(),
    }),
    // After each open: make its Familiar the first time.
    setup: async (workspace) => {
      if (!(await workspace.familiars.list()).length) {
        await workspace.familiars.create({ name: 'Bot' })
      }
    },
  })

  override alarm() {
    return this.workspace.alarm()
  }

  async greet() {
    return this.workspace.use(async (workspace) => {
      const [familiar] = await workspace.familiars.list()
      const dm = await workspace.rooms.get(
        await workspace.rooms.dm(familiar.id, 'owner'),
      )
      return dm!.post({
        author: { id: 'owner', name: 'Sam' },
        text: 'Hello',
        requestId: crypto.randomUUID(),
      })
    })
  }
}
```

The factory returns `openWorkspace`'s options except storage, the clock and wake handling, which the adapter supplies. It runs each time the object opens, including after eviction, then `setup`, before any request or alarm reaches the workspace. A real host registers its provider, credentials and notifications in the factory, and creates its Familiars and rooms in `setup`.

MCP servers the owner adds connect over HTTP through the Worker's `fetch`; pass `mcpFetch` to restrict where. A connected server that holds its event stream open keeps the object awake, which Cloudflare bills for; one that doesn't lets it sleep. Local MCP commands can't run in a Worker.

To take images, pass `images: { processor: createCloudflarePiImages(), maxPixels: 16_000_000 }`, with the processor from `@familiar-ai/cloudflare/images`. The lower cap keeps decoding within the object's 128 MB of memory. A large image blocks the object for a second or two while it's prepared.

Configure a SQLite Durable Object binding and migration in Wrangler. The Cloudflare Worker example's [`wrangler.jsonc`](https://github.com/AidanZealley/familiar/blob/main/examples/cloudflare-worker/wrangler.jsonc) is a working configuration.

## Lifecycle

- Reach the workspace through `use()`. It arms recovery before any work starts.
- Don't call the workspace's `dismiss()` yourself.
- `terminate()` permanently refuses that object ID. Its history stays in storage.

The adapter keeps the alarm set: every `heartbeatMs` (default one minute) while work is running, so a lost process's work resumes, and for the next wake time, such as a reminder, while it sleeps.

## Serving HTTP

Serve the API from the object's `fetch` handler, inside `use()`:

```ts
override fetch(request: Request) {
  return this.workspace.use((workspace) =>
    // Your Worker authenticated the request before routing it here.
    createHttpApi(workspace, {
      authenticate: () => author,
      // Your allowlist of operations, as in Serve the API.
      allow: (_, operation) => CHAT.has(operation),
      upgradeWebSocket,
    }).fetch(request),
  )
}
```

Import `upgradeWebSocket` from `@familiar-ai/cloudflare`, not from Hono: plugins' WebSocket routes don't work with Hono's own Workers adapter.

`author` is whoever your Worker authenticated; decide what they may do as in [Serve the API](/familiar/build/serve-the-api/#decide-who-may-do-what). Each object is one workspace, so give each tenant its own object, chosen from the session as in [One workspace per tenant](/familiar/build/serve-the-api/#one-workspace-per-tenant). The repository's [Cloudflare Worker example](https://github.com/AidanZealley/familiar/tree/main/examples/cloudflare-worker) routes `/bots/<name>/api/*` to one object per name, behind one shared bearer token.

## Keys and secrets

Your host decides where these live. Keys you already have go in Worker secrets: a provider finds its usual one, such as `OPENAI_API_KEY`, by itself.

Values that arrive or change while running, such as MCP tokens, plugin secrets and ChatGPT logins, need a store. Use your own `SecretStore` and `CredentialStore`, or these, which encrypt them in the object's storage:

```ts
import {
  durableCredentialStore,
  durableSecretStore,
} from '@familiar-ai/cloudflare'

// In the `workspace` factory:
const { storage } = this.ctx
const key = this.env.FAMILIAR_KEY
const credentials = durableCredentialStore(storage, key)
const models = createModels({ credentials })
models.setProvider(openaiProvider())
return {
  models,
  secrets: durableSecretStore(storage, key),
  // …
}
```

Make the key with `openssl rand -base64 32` and save it with `wrangler secret put FAMILIAR_KEY`. Values stored under another key read as unset, so if you lose it, enter them again.

## ChatGPT sign-in

Call `registerSignIn()` from `@familiar-ai/cloudflare/sign-in` once, at the top of your Worker's module, then set up sign-in as in [Models and sign-in](/familiar/build/models-and-sign-in/#chatgpt-sign-in). Give `createModels` a credential store, as above, or the login is lost when the object is evicted. Objects sharing a Worker process can't sign in at the same time: the second is told the port is in use.

## What's been verified

Local workerd tests cover reminders across eviction, recovery of an interrupted reply, termination, MCP tools with a saved token, plugin WebSockets and starting a ChatGPT sign-in, with scripted models. On a deployed Worker, ChatGPT sign-in, replies from a real model, reminders, MCP tools, 15-megapixel images and stored logins surviving a redeploy were checked by hand in December 2026. Other providers' models haven't been.
