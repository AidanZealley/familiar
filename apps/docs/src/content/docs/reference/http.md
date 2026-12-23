---
title: HTTP API and events
description: Every route createHttpApi serves, and the server-sent events each stream sends.
---

`createHttpApi(workspace, options)` serves these routes, relative to wherever you mount it, such as `/api`. [`packages/core/src/http`](https://github.com/AidanZealley/familiar/tree/main/packages/core/src/http) owns the contract, and the client imports its types.

Each request goes through, in order:

1. `authenticate`: `undefined` answers 401.
2. The body limit, `maxBodySize` (default `DEFAULT_MAX_BODY_SIZE`, 20 MiB + 64 KiB, room for one image upload): 413.
3. `allow(author, operation, resource)`: anything but `true` answers 403. The operation is in the tables below, and `resource` is `{ familiar }` or `{ room }` from the path. See [Decide who may do what](/familiar/build/serve-the-api/#decide-who-may-do-what).
4. The route: 404 for a Familiar or room that doesn't exist. Someone else's DM is always 404, whatever `allow` says.

Errors are JSON `{ error }`.

## Familiars

Operations `familiars.*`, `model.*`, `capabilities.*` and `questions.answer`, asked with `{ familiar }` except `list` and `create`. `…` is `/familiars/:familiar`.

| Route                        | Operation                | Body                                                                   | Answers                 |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------- | ----------------------- |
| `GET /familiars`             | `familiars.list`         |                                                                        | 200 `FamiliarSummary[]` |
| `POST /familiars`            | `familiars.create`       | `{ name, persona?, avatar?, chatModel?, memoryModel?, capabilities? }` | 201 `{ id }`            |
| `PATCH …`                    | `familiars.update`       | `{ name?, persona?, avatar?, chatModel?, memoryModel? }`               | 204                     |
| `DELETE …`                   | `familiars.remove`       |                                                                        | 204                     |
| `POST …/dm`                  | `familiars.dm`           |                                                                        | 200 `{ room }`          |
| `GET …/model/options`        | `model.options`          |                                                                        | 200 `ModelOption[]`     |
| `PUT …/model`                | `model.set`              | `{ provider, modelId }`                                                | 204                     |
| `PUT …/model/thinking-level` | `model.setThinkingLevel` | `{ level }`                                                            | 204                     |
| `GET …/capabilities`         | `capabilities.get`       |                                                                        | 200 `{ plugins, mcp }`  |
| `PUT …/capabilities`         | `capabilities.set`       | `{ plugins?, mcp? }`                                                   | 204                     |
| `GET …/tool-tokens`          | `capabilities.get`       |                                                                        | 200 `{ tokens }`        |
| `GET …/context`              | `context.get`            |                                                                        | 200 `ContextUse`        |
| `POST …/questions/:question` | `questions.answer`       | `Answer`                                                               | 204; 409 already gone   |

- A model must be one of the workspace's `modelChoices`, or the request answers 400. A `memoryModel` may add a `thinkingLevel`. `null` returns a persona, avatar or model to the default.
- An avatar is a string of up to 64 characters that your UI interprets.
- `dm` gets or creates the DM between that Familiar and the person asking.
- Capabilities are plugin and MCP connection names. Each list given replaces that kind. Without `capabilities`, a new Familiar uses the workspace's defaults.
- Removing a Familiar stops its work. Its DMs stay readable but refuse new messages.
- An `Answer` is `{ action: 'accept', content? }` or `{ action: 'decline' }`, for a tool approval, an MCP server's question or a plugin's private form.

**Workspace defaults**, operations `defaults.get` and `defaults.set`:

| Route                        | Body                            | Answers                                                    |
| ---------------------------- | ------------------------------- | ---------------------------------------------------------- |
| `GET /defaults/models`       |                                 | 200 `{ chat, memory, decision, options, decisionOptions }` |
| `PUT /defaults/models`       | `{ chat?, memory?, decision? }` | 204                                                        |
| `GET /defaults/capabilities` |                                 | 200 `{ plugins, mcp }`                                     |
| `PUT /defaults/capabilities` | `{ plugins?, mcp? }`            | 204                                                        |

Each default model is `{ provider, modelId, thinkingLevel? }`.

## Rooms

Operations `rooms.*` and `jobs.stop`, asked with `{ room }` except `list` and `create`.

| Route                              | Operation       | Body                                              | Answers                |
| ---------------------------------- | --------------- | ------------------------------------------------- | ---------------------- |
| `GET /rooms`                       | `rooms.list`    |                                                   | 200 `RoomListing[]`    |
| `POST /rooms`                      | `rooms.create`  | `{ name, familiars }`                             | 201 `{ id }`           |
| `PATCH /rooms/:room`               | `rooms.update`  | `{ name?, familiars?, archived: false? }`         | 204                    |
| `DELETE /rooms/:room`              | `rooms.archive` |                                                   | 204                    |
| `POST /rooms/:room/messages`       | `rooms.post`    | `{ text, requestId, mentions?, images?, files? }` | 202 `{ entry }`        |
| `POST /rooms/:room/images`         | `rooms.post`    | the image's bytes                                 | 201 `ImageRef`         |
| `POST /rooms/:room/files?name=`    | `rooms.post`    | the file's bytes                                  | 201 `FileRef`          |
| `GET /rooms/:room/images/:id`      | `rooms.history` |                                                   | 200 the image          |
| `GET /rooms/:room/files/:id`       | `rooms.history` |                                                   | 200 the file           |
| `POST /rooms/:room/notes`          | `rooms.note`    | `{ text, requestId }`                             | 202 `{ entry }`        |
| `POST /rooms/:room/read`           | `rooms.read`    | `{ entry }`                                       | 204                    |
| `GET /rooms/:room/history`         | `rooms.history` |                                                   | 200 `{ items, next? }` |
| `POST /rooms/:room/retry`          | `rooms.retry`   | `{ reply }`                                       | 202                    |
| `POST /rooms/:room/stop`           | `rooms.stop`    |                                                   | 202                    |
| `POST /rooms/:room/jobs/:job/stop` | `jobs.stop`     |                                                   | 202                    |

A refused message, note or room change answers 400.

- **Rooms.** `GET /rooms` lists every named room and the person's own DMs. Archiving hides a named room and closes it to messages; `archived: false` reopens it. A DM can't be archived.
- **Messages.** The author is whoever `authenticate` returned. Make one `requestId` per message and reuse it on every retry: a repeat from the same author posts once and answers the first entry. The entry's data carries the `requestId`, so a client can match its pending message to the entry the stream delivers. Bounds are `MESSAGE_LIMITS`, `IMAGE_LIMITS` and `FILE_LIMITS` in the [Core API](/familiar/reference/core/#types).
- **Mentions** are `{ kind: 'familiar' | 'person', id, start, end }`, the span of an `@Name` in the text. In a named room, a message goes to the Familiars it mentions, or all of them if it mentions none.
- **Notes** are context for the room's Familiars, such as "Sam joined". No one replies to them. They're for the host's code, not people.
- **Read** moves the person's read marker forward to `entry`. Their own messages move it too.
- **Retry** takes a failed reply's entry ID. Its Familiar answers the same entry again; asking twice starts it once.
- **Stop** stops that room's turns only. Its background jobs carry on; `jobs.stop` stops one, and answers 202 for one that has already ended.
- **History** takes Pi's inclusive `minEntryId` and `maxEntryId`, `order` (`ascending` or `descending`, the default) and `limit` (1–200, default 50), and answers Pi's page.

### Images

Upload each image as soon as it's attached, then post the message with the IDs, up to 10.

- The upload body is the raw bytes, up to 20 MB. Any `Content-Type` works: Familiar reads the type from the bytes.
- The host prepares it, at most 1568 pixels on the longest side. The ID is a hash of the prepared bytes.
- Refusals answer `{ error, code }`: 415 `unsupported` (not PNG, JPEG, GIF or WebP), 422 `too-large` or `unreadable`, and 501 `unavailable` when the host passed no `images` option. A message naming an image that isn't stored answers 400 `missing`.
- An upload no message names is removed after a day. Posting keeps it for good.
- `GET /rooms/:room/images/:id` is cacheable forever, so use it as an `<img src>`.

### Files

Upload each file as soon as it's attached, then post the message with the IDs, up to 10.

- The upload body is the raw bytes, up to 256 MB, streamed to the host's store. `maxBodySize` doesn't apply.
- Refusals answer `{ error, code }`: 413 `too-large`, 507 `full`, and 501 `unavailable` when the host passed no `files` option. A message naming a file that isn't kept answers 400 `missing`.
- `GET /rooms/:room/files/:id` downloads one a message or reply carries, or answers 404 once the host no longer keeps it. It's always an attachment of type `application/octet-stream`, as its name and bytes may come from a Familiar's computer: don't show one inline from your app's origin. Knowing the ID is enough in any room the person can read.

## Memory and schedules

Asked with `{ familiar }`, under `/familiars/:familiar`.

| Route                              | Operation          | Answers                  |
| ---------------------------------- | ------------------ | ------------------------ |
| `GET …/memory/section`             | `memory.read`      | 200 `{ text }`           |
| `GET …/memory/pages/:subject`      | `memory.read`      | 200 `{ profile, notes }` |
| `GET …/memory/journal/:month`      | `memory.read`      | 200 `{ lines }`          |
| `POST …/memory/notes/:note/forget` | `memory.forget`    | 204                      |
| `DELETE …/schedules/:id`           | `schedules.cancel` | 204                      |
| `POST …/schedules/:id/pause`       | `schedules.pause`  | 204                      |
| `POST …/schedules/:id/resume`      | `schedules.resume` | 204                      |

Each answers 404 for no such subject, note or schedule. A month is `YYYY-MM`. A paused schedule keeps its `next` time; a one-off that falls due meanwhile runs, late, once resumed.

## Monitors and webhooks

| Route                               | Operation                 | Body              | Answers             |
| ----------------------------------- | ------------------------- | ----------------- | ------------------- |
| `GET …/monitors`                    | `monitors.list`           |                   | 200 `MonitorView[]` |
| `DELETE …/monitors/:id`             | `monitors.remove`         |                   | 204                 |
| `POST …/monitors/:id/see-less`      | `monitors.seeLess`        |                   | 200 `SeeLess`       |
| `PUT …/monitors/:id/proactivity`    | `monitors.setProactivity` | `{ proactivity }` | 204                 |
| `PUT …/webhooks/:id`                | `webhooks.use`            | `{ on }`          | 204                 |
| `GET /monitors/webhooks`            | `webhooks.list`           |                   | 200 `WebhookView[]` |
| `POST /monitors/webhooks`           | `webhooks.add`            | `{ name }`        | 200 `Webhook`       |
| `GET /monitors/webhooks/:id/values` | `webhooks.values`         |                   | 200 `LatestValue[]` |
| `DELETE /monitors/webhooks/:id`     | `webhooks.remove`         |                   | 204                 |

Routes written with … are under `/familiars/:familiar`, asked with `{ familiar }`. Switching a webhook off for a Familiar, or removing it, ends the monitors that read it.

See less steps a monitor's proactivity down one level and answers the level it was, for undo; at `quiet` it changes nothing and answers `{ outcome: 'ask' }`.

### Sending to a webhook

`createWebhookApi(workspace)` takes the messages. A webhook's `token` is its only check, so mount it outside `createHttpApi`. The daemon mounts it at `/api/webhooks`.

| Route          | Meaning                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `POST /:token` | Something happened: becomes the latest value, and can fire events         |
| `PUT /:token`  | This is the value now: becomes the latest value, and never fires an event |

- The body is JSON up to 64 KiB, or a CloudEvent (`application/cloudevents+json`), of which `data` is the value.
- A CloudEvent's `subject` says which thing it's about, and each subject has its own latest value.
- It answers 204 once stored and evaluated, 400 for a body it can't read, 404 for no such webhook, and 422 for a new subject past the 500 a webhook keeps.

## The person asking

| Route       | Operation   | Body       | Answers            |
| ----------- | ----------- | ---------- | ------------------ |
| `GET /me`   | `me.get`    |            | 200 `{ id, name }` |
| `PATCH /me` | `me.update` | `{ name }` | 204                |

The name set here wins over the one `authenticate` gives, from the person's next message.

## Usage

| Route                                | Operation        | Answers            |
| ------------------------------------ | ---------------- | ------------------ |
| `GET /usage/summary?days=`           | `usage.summary`  | 200 `UsageSummary` |
| `GET /usage/requests?before=&limit=` | `usage.requests` | 200 `UsagePage`    |

Days are in the workspace's time zone. Compaction summaries have no time, so their spend is only in `lifetime`.

## Account

Every route answers 404 when the host passed no `account`. `AccountState` is `{ provider, status }`, with `error` after a failed sign-in, and `url` and `paste` during one.

| Route                          | Operation              | Body       | Answers            |
| ------------------------------ | ---------------------- | ---------- | ------------------ |
| `GET /account`                 | `account.state`        |            | 200 `AccountState` |
| `POST /account/sign-in`        | `account.signIn`       |            | 202                |
| `POST /account/sign-in/answer` | `account.answerSignIn` | `{ text }` | 202                |
| `DELETE /account/sign-in`      | `account.cancelSignIn` |            | 204                |
| `POST /account/sign-out`       | `account.signOut`      |            | 204                |

## Push

Every route answers 404 when the host passes no `push`. Familiar validates the subscription and hands it to the `PushHost` with the authenticated `Author`.

| Route                        | Operation          | Body                        | Answers       |
| ---------------------------- | ------------------ | --------------------------- | ------------- |
| `GET /push/key`              | `push.key`         |                             | 200 `{ key }` |
| `POST /push/subscriptions`   | `push.subscribe`   | `PushSubscription.toJSON()` | 204           |
| `DELETE /push/subscriptions` | `push.unsubscribe` | `PushSubscription.toJSON()` | 204           |

## Connections and MCP

| Route                                                 | Operation                        | Body                      | Answers                |
| ----------------------------------------------------- | -------------------------------- | ------------------------- | ---------------------- |
| `GET /connections`                                    | `connections.list`               |                           | 200 `ConnectionInfo[]` |
| `PUT /connections/:kind/:name/secrets/:secret`        | `connections.setSecret`          | `{ value }`               | 204                    |
| `DELETE /connections/:kind/:name/secrets/:secret`     | `connections.deleteSecret`       |                           | 204                    |
| `PATCH /connections/:kind/:name/tools/:tool/settings` | `connections.updateToolSettings` | part of `ToolSettings`    | 204                    |
| `POST /mcp`                                           | `mcp.add`                        | `McpServer`               | 201                    |
| `DELETE /mcp/:name`                                   | `mcp.remove`                     |                           | 204                    |
| `POST /mcp/:name/reconnect`                           | `mcp.reconnect`                  |                           | 202                    |
| `PATCH /mcp/:name/live-updates`                       | `mcp.setListenForUpdates`        | `{ enabled, confirmed? }` | 204 or 409             |
| `PUT /mcp/:name/transport`                            | `mcp.setTransport`               | the new `transport`       | 204                    |
| `PATCH /mcp/:name`                                    | `mcp.setMode`                    | `{ mode }`                | 204                    |

- `:kind` is `plugin` or `mcp`. A missing connection or server answers 404.
- Secret values must be visible ASCII. No route returns one.
- Tool settings are `{ enabled, askBeforeRunning }`; send either.
- `POST /mcp` answers 400 for a malformed server and 404 for a name already taken. Any other server is saved; one that can't connect shows as `failed` in `GET /connections`.
- `PATCH /mcp/:name/live-updates` takes `{ enabled: boolean, confirmed?: number }` for HTTP servers. Turning updates off returns 409 with `{ count }` if more monitors would be removed than confirmed (default 0). Ask the user before retrying with `confirmed` set to that count. Success returns 204.
- `mode` is `eager` (tools offered on every request), `code` (called from code mode scripts) or `null`, which chooses code mode above `AUTO_CODE_TOKENS` (3,000) of tool declarations. `GET /connections` shows each server's `mode`, `effectiveMode` and `weight`, and in `pushesUpdates` whether monitors can watch its resources.

```ts
type McpServer = {
  name: string // lowercase letters, digits and hyphens, up to 32
  transport:
    | {
        type: 'http'
        url: string
        auth: { type: 'none' | 'bearer' }
        listenForUpdates?: boolean
      }
    | { type: 'stdio'; command: string; args?: string[] }
  mode?: 'eager' | 'code'
}
```

## Plugin routes

A plugin's own routes are under `/plugins/<name>/familiars/:familiar`, asked as `plugins.<name>` with `{ familiar }`. See [routes](/familiar/reference/plugins/#routes).

## Events

Four server-sent event streams. Each source is its own `allow` operation:

- `GET /events`: `events.familiars`, `events.rooms`, `events.me` and `events.account`, each sending the document of that name (`account` as its own event).
- `GET /familiars/:familiar/events`: `events.model`, `events.memory`, `events.schedules` and `events.monitors`.
- `GET /rooms/:room/events`: `events.room`, sending the log's `view` and `ops`, then the `turns` and `jobs` documents.
- `POST /rooms/:room/live/events`: `events.live`, sending `live` events for the [live values](/familiar/reference/core/#live-values) its body names: `{ sources: [{ familiar, source }] }`, 1 to 100 of them. To watch others, open it again. A malformed list answers 400.

`allow` is asked once per source when a stream connects, so revoking access applies from the next connection. A stream every source refuses answers 403.

| Event          | Data                     | Meaning                                            |
| -------------- | ------------------------ | -------------------------------------------------- |
| `protocol`     | `{ version: 8 }`         | Always first. Stop if you don't speak it           |
| `view`         | Pi's `ConversationView`  | The room log's view, whole                         |
| `ops`          | Chord ops                | Each commit's changes to the view                  |
| `document`     | `{ name, value }`        | A whole document                                   |
| `document.ops` | `{ name, ops }`          | Each commit's changes to that document             |
| `account`      | `AccountState` or `null` | The sign-in state, whole; `null` with no `account` |
| `live`         | `{ source, update }`     | A live value or problem, by its place in the body  |

- Apply ops in order to the last whole value. After a reconnect, everything arrives whole again.
- A room's view starts at its newest entries, or at `?from=<entry>`, so a reconnecting client misses nothing.
- `rooms` lists each room as `GET /rooms` does, with its newest entry, unread count, turns and background jobs, so a room list needs no stream per room.
- `turns` holds at most one entry per Familiar: `queued`, `elsewhere` (busy in another room) or `running` with the reply so far.
- `jobs` holds the room's [background jobs](/familiar/reference/client/#background-jobs) under way, at most one per Familiar.
- The server sends a comment every 15 seconds to keep the connection open.
