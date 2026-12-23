---
title: Core API
description: openWorkspace, its options, the workspace it returns, its Familiars and rooms, and core's entry points.
---

The TypeScript declarations in [`packages/core/src`](https://github.com/AidanZealley/familiar/tree/main/packages/core/src) are the full contract. This page lists what hosts use.

## Entry points

| Import                                | Contents                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@familiar-ai/core`                   | `openWorkspace`, plugin and tool helpers, errors and types                                |
| `@familiar-ai/core/http`              | `createHttpApi`, `HttpApi`, `Operation`, `Allow` and wire types                           |
| `@familiar-ai/core/models`            | Pi's `createModels` and model types, including `CredentialStore`                          |
| `@familiar-ai/core/models/openai`     | `openaiProvider`                                                                          |
| `@familiar-ai/core/models/openrouter` | `openrouterProvider`                                                                      |
| `@familiar-ai/core/models/faux`       | `fauxProvider`, `fauxAssistantMessage` and other scripted-model helpers                   |
| `@familiar-ai/core/models/scripted`   | `scriptedModels`: faux models that answer each request with a script                      |
| `@familiar-ai/core/storage/memory`    | `MemoryStorage`                                                                           |
| `@familiar-ai/core/extensions`        | Pi Durable's extension types and helpers                                                  |
| `@familiar-ai/core/node`              | Node building blocks. See [Plugin API](/familiar/reference/plugins/#node-building-blocks) |
| `@familiar-ai/core/diagnostics`       | Memory internals and notice wording for evaluation tools                                  |

The model and extension entries re-export Pi at the exact version core depends on.

## openWorkspace(options)

Opens a workspace over its storage, resumes unfinished work and starts background work. Returns `Promise<Workspace>`. Use one process per storage, and `dismiss()` it when done.

A workspace holds Familiars and the rooms people talk to them in. Each Familiar has its own memory, schedules and model; plugins, MCP servers, secrets and the model login are shared. Familiars and rooms are stored, so create them once, on the first open.

| Option                | Required | Meaning                                                                                                  |
| --------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `storage`             | yes      | Pi Durable `Storage`                                                                                     |
| `models`              | yes      | Pi `Models` with providers registered                                                                    |
| `chatModel`           | yes      | `{ provider, modelId }`, the default chat model. Must be in `modelChoices`                               |
| `timeZone`            | yes      | IANA zone, for memory's dates and schedules. Throws if invalid                                           |
| `memoryModel`         |          | The default model for memory's filing, which can be cheaper. Default `chatModel`                         |
| `modelChoices`        |          | `{ model, thinkingLevel, replaces? }[]`. Must include both defaults. Default `chatModel` at medium       |
| `hostInstructions`    |          | Added after each Familiar's persona, such as what your UI renders                                        |
| `account`             |          | `{ provider, login }`: lets the owner sign in to `provider`. OpenAI needs `getDeviceId`                  |
| `plugins`             |          | `FamiliarPlugin[]`                                                                                       |
| `defaultCapabilities` |          | `{ plugins?, mcp? }` a new Familiar uses. Used on the first open only                                    |
| `secrets`             |          | `SecretStore`, one per workspace. Without it, every secret is missing                                    |
| `fetch`               |          | Tools' network access. Default on Node: refuses every address that isn't public; elsewhere the runtime's |
| `mcpFetch`            |          | Fetch for owner-configured HTTP MCP servers                                                              |
| `mcpStdio`            |          | Factory for owner-configured local MCP commands. Without it, they show as failed                         |
| `images`              |          | `{ processor, maxPixels? }`. Without it, uploads are refused as `unavailable`. See [Images](#images)     |
| `files`               |          | A `FileStore`. Without it, uploads are refused as `unavailable`. See [Files](#files)                     |
| `codemodeSandbox`     | yes      | Runs code mode's scripts: `CodemodeSandbox` from `@earendil-works/pi-codemode` on Node                   |
| `contextBudget`       |          | Tokens per request before older context is compacted. Default 128,000                                    |
| `notify`              |          | Delivers scheduled replies and plugins' notifications. See [Notifications](#notifications)               |
| `maxJobSteps`         |          | Rounds of tool calls a background job takes before it must report. Default `MAX_JOB_STEPS`, 150          |
| `maxSchedules`        |          | Schedules each Familiar keeps at once. Default 50                                                        |
| `maxProactiveCalls`   |          | Monthly limit for automatic setup steps and notice rewrites. Default 300                                 |
| `people`              |          | `Author[]`: what people are called at first. Used on the first open only                                 |
| `onWake`              |          | For evictable hosts; replaces in-process timers. See [Host on Cloudflare](/familiar/build/cloudflare/)   |
| `now`, `setTimer`     |          | Clock and timer overrides, for tests                                                                     |

### Notifications

`notify(notification, context?)` receives `{ title, body, url? }`. A scheduled run also passes `{ scheduleId, creator }`, where `creator` is the `Author` who made the schedule, or `undefined`; one that stays quiet sends nothing. A monitor's notice passes `{ monitorId, creator, proactivity, about }`: `proactivity` is `notify` or `follow-up` (quiet monitors send nothing), and `about` is `fired`, `repeat` or `silent`. A plugin's notification has no context.

Familiar never chooses recipients; your host does. The creator is attribution, not a recipient. [Serve the API](/familiar/build/serve-the-api/#notifications) has an example.

### Tool author

`await familiar(context).author()` is the person a tool call runs for: the message's author, a scheduled run's creator, or whoever asked for a background job. A chain of Familiar replies keeps the person who started it, and so do nested calls and calls rerun after a crash. It's `undefined` for memory filing and other work no person asked for. MCP tools don't receive it.

Familiar stores no permissions; a tool, or the API behind it, checks the author. See [Identity is not permission](/familiar/build/serve-the-api/#identity-is-not-permission).

## Workspace

**Familiars**

| Member                                                               | Meaning                                                                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `familiars.list()`, `familiars.watch()`                              | `FamiliarSummary[]`: each `id`, `name`, and any `persona` and `avatar`                                      |
| `familiars.create(identity)`                                         | `{ name, persona?, avatar?, chatModel?, memoryModel?, capabilities? }`. Returns the Familiar                |
| `familiars.update(id, change)`                                       | Change any of those but `capabilities`; `null` returns one to the default                                   |
| `familiars.get(id)`                                                  | Its `WorkspaceFamiliar`, or `undefined`                                                                     |
| `familiars.remove(id)`                                               | Remove it and stop its work                                                                                 |
| `modelOptions()`                                                     | Every model a Familiar may run on                                                                           |
| `modelDefaults()`, `setModelDefaults({ chat?, memory?, decision? })` | The default chat and memory models, each with its `thinkingLevel`, and the decision model (`null` for none) |
| `decisionOptions()`, `decide(context, timeout)`                      | The classifier models on offer, and answers from the chosen one, or `undefined`                             |
| `defaultCapabilities()`, `setDefaultCapabilities(change)`            | The plugins and MCP connections new Familiars use                                                           |

- `decide` takes a third argument, the Familiar the call is charged to, or a function that picks it from the answers.
- A Familiar's prompt opens with `You are {name}.`, then its `persona`, or `defaultPersona` without one. Its name also titles its notifications.
- An `avatar` is a string of up to 64 characters that your UI interprets; core never reads it.
- Without `capabilities`, a new Familiar uses the defaults. A plugin added to the workspace later is off for every Familiar until turned on.
- A removed Familiar leaves its named rooms and its webhooks, its DMs stay readable but refuse new messages, and rooms keep its replies.
- **Monitors.** A Familiar writes monitors with its tools: a state or an event, read from webhooks or MCP resources, that posts a notice in its room. They need a host that stays up: with `onWake`, Familiars can't create them. `createWebhookApi(workspace)` accepts bodies up to 64 KiB.

**Rooms**

| Member                       | Meaning                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `rooms.list(person?)`        | `RoomListing[]`. With a host author ID: every named room and only that person's DMs |
| `rooms.watch(person?)`       | Watch of the same, by ID                                                            |
| `rooms.create(setup)`        | A named room, `{ name, familiars }`. Returns its ID                                 |
| `rooms.update(id, change)`   | Change a named room's name or Familiars. `archived: false` unarchives it            |
| `rooms.archive(id)`          | Hide a named room and close it to messages, keeping its history                     |
| `rooms.dm(familiar, person)` | The DM between a Familiar and a person, by host author ID, created if new           |
| `rooms.get(id, person?)`     | A `RoomApi`. With a host author ID, `undefined` for someone else's DM               |

A `RoomListing` is the room's setup plus `last`, its newest entry worth showing; `unread`, the entries the person hasn't read; `turns`, each turn in progress as `{ familiar, status }`; and `jobs`, each background job likewise. The [client reference](/familiar/reference/client/#rooms-list) has the full type.

Each `RoomApi` has:

| Member                                                          | Meaning                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `post({ author, text, requestId, mentions?, images?, files? })` | Post a message and start the turns it causes. Returns its entry ID             |
| `note({ text, requestId })`                                     | Post a note: context the Familiars see on their next turn, with no reply       |
| `watch(window?)`                                                | The log's view, then each commit. Default the newest 50 entries, or `{ from }` |
| `watchTurns()`                                                  | Activity by Familiar: `queued`, `elsewhere` or `running` with the reply so far |
| `read(person, entry)`                                           | Move a person's read marker forward to `entry`                                 |
| `history(query, limit)`                                         | Pi's `{ items, next? }` page                                                   |
| `retry(reply)`                                                  | Try a failed reply's turn again, by its entry ID                               |
| `stop()`                                                        | Stop this room's turns. Its background jobs carry on                           |
| `watchJobs()`                                                   | Background jobs under way for this room, by Familiar                           |
| `stopJob(id)`                                                   | Stop one of them. Does nothing once it has ended                               |

- **Who answers.** A DM's message goes to its Familiar. In a named room, it goes to the Familiars it mentions, or all of them if it mentions none. Each decides whether to reply, and can call `stay_quiet` to post nothing.
- **Mentions** are `{ kind: 'familiar' | 'person', id, start, end }`, spanning an `@Name` in the text. A mention of a Familiar outside the room throws `MessageError`.
- **Request IDs.** A repeated `requestId` from the same author posts once and returns the first entry. It's stored in the entry's data, so a client can match a pending message to it.
- **Familiars talking to each other.** A reply goes to the other Familiars it mentions, or all of them. A chain stops being delivered at depth 10 since a person last spoke.
- **Passing a message on.** With `allowRoomTools`, a Familiar in a DM can offer to pass a person's message to another with `forward_message`. Core posts the person's stored message in their DM with that Familiar, with `forwardedBy` in its data, and refuses the message being answered, so the person is asked first. `allow` is asked for `familiars.list`, `familiars.dm` and `rooms.post`.
- **One input at a time.** Each Familiar handles one input at a time across all its rooms. A reply, with its tool calls, is posted once its run ends.
- An archived room, or a removed Familiar's DM, throws `RoomError` on `post`.

**Each Familiar**, a `WorkspaceFamiliar`

| Member                                            | Meaning                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `id`                                              | Its `FamiliarId`                                                      |
| `models()`                                        | Each chat model with its `name` and supported `thinkingLevels`        |
| `watchModel()`                                    | Its model and level, Pi's `AgentState`                                |
| `setModel(ref)`, `setThinkingLevel(level)`        | Its own chat model, and the current model's level. Throw `ModelError` |
| `capabilities()`, `setCapabilities(change)`       | `{ plugins, mcp }` it uses. Each list given replaces that kind        |
| `toolTokens()`                                    | Estimated tokens its tools add to every request                       |
| `context()`                                       | What fills its context, its newest input and its compaction limits    |
| `watch()`                                         | Its working context across every room, for inspection. Never show it  |
| `memory.watch()`                                  | Its memory's subjects                                                 |
| `memory.page(subject)`, `memory.journal(month)`   | A subject's `{ profile, notes }`, and a month's journal lines         |
| `memory.section()`                                | The memory section of the prompt, as the model sees it                |
| `memory.forget(note)`                             | Forget a note; its page's profile is cleared until that night         |
| `schedules.watch()`                               | Its schedules                                                         |
| `schedules.cancel(id)`, `pause(id)`, `resume(id)` | A paused one-off whose time passes runs, late, once resumed           |
| `monitors.list()`, `monitors.watch()`             | Its monitors, each with its current state                             |
| `monitors.remove(id)`, `seeLess(id)`              | Stop one, or step it down a level. Throw `MonitorError`               |
| `monitors.setProactivity(id, level)`              | Set how proactively it tells, such as to undo See less                |

**Shared**

| Member                                                                                                                       | Meaning                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `people.get(author)`, `people.watch(author)`                                                                                 | An `Author` with the name they chose, if any                                  |
| `people.rename(id, name)`                                                                                                    | What Familiars call a person, from their next message                         |
| `connections.list()`                                                                                                         | Plugin and MCP connections, their tools, and whether each secret is set       |
| `connections.setSecret(connection, name, value)`                                                                             | Store a secret. `connection` is `{ kind, name }`                              |
| `connections.deleteSecret(connection, name)`                                                                                 | Remove a secret                                                               |
| `connections.updateToolSettings(connection, tool, change)`                                                                   | `{ enabled?, askBeforeRunning? }`                                             |
| `mcp.add(server)`, `mcp.remove(name)`, `mcp.reconnect(name)`, `mcp.setMode(name, mode)`, `mcp.setTransport(name, transport)` | Owner-configured MCP servers. `add` and `setTransport` throw `McpConfigError` |
| `images.upload(bytes)`, `images.get(id)`                                                                                     | See [Images](#images)                                                         |
| `files.upload(name, bytes)`, `files.open(id)`                                                                                | See [Files](#files)                                                           |
| `questions.answer(familiar, id, answer)`                                                                                     | Answer a tool approval, an MCP server's question or a private form            |
| `monitors.webhooks.list()`, `add({ name })`, `remove(id)`, `values(id)`                                                      | Webhooks, and the latest value about each subject. Throw `WebhookError`       |
| `monitors.webhooks.use(id, familiar, on)`                                                                                    | Switch one on or off for a Familiar; new ones are off for all                 |
| `monitors.receive(token, { kind, subject?, value })`                                                                         | A message to a webhook: `'stored'`, `'unknown'` or `'full'`                   |
| `live.watch({ room, familiar, source }, listener)`                                                                           | A value that stays current. See [Live values](#live-values)                   |
| `account`                                                                                                                    | The account's API, if `account` was passed                                    |

**Lifecycle**

| Member               | Meaning                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `usage`              | Spend by window (`summary(days)`) and call by call (`requests(page)`)         |
| `wake()`, `resume()` | For hosts that pass `onWake`                                                  |
| `closed`             | Settles on dismissal or a storage failure. A failed instance must be reopened |
| `dismiss()`          | Close the workspace, its account, MCP connections and plugins                 |
| `plugins`            | The plugins it was opened with, whose routes `createHttpApi` mounts           |

## Background jobs

A Familiar can do one long job in the background while its chat goes on. It starts one itself with its `start_job` tool, when a person asks or for anything likely to take more than about a minute. There's nothing to turn on, and no call for your host to make.

- **The job** runs in a conversation of the Familiar's own, with its persona, memory search, plugins and MCP tools, but none of the chat. It sees only the brief it was given.
- **The report.** Its end is posted in the room it was asked for in, as a `JOB_KIND` entry (`JobData`), and the Familiar replies to it as an ordinary turn. The job's own steps never join the chat or memory. A job a person stopped gets no reply.
- **Showing it.** `watchJobs()` lists each job with its `title`, `startedAt`, `status`, the tool it's `doing` and any `questions` it waits on. It's derived from the job itself, so a job is listed exactly while it runs. The client has it as [`jobs`](/familiar/reference/client/#background-jobs).
- **Who.** Only a person's message starts a job, and its tools act for that person. Only they can change it; anyone who may use the room can stop it.
- **Approvals** wait as long as they need to, through restarts, and new messages in the chat don't dismiss them. Answer them with `questions.answer`, like any other.
- **Exclusive tools.** While a job runs, the chat can't call tools marked [`exclusive`](/familiar/reference/plugins/#definetooltool), such as the computer's.
- **Ending early.** A job ends if its Familiar is removed or leaves the room, or the room is archived. At `maxJobSteps` it stops using tools and reports what it has.

## Live values

`live.watch` tells `listener` a source's value, then each change, until you call the function it returns. The `familiar` must be in the `room`, and a source is one of:

| Source                     | Read                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `{ connection, resource }` | An MCP resource by URI, each time its server says it changed. The connection must push updates                  |
| `{ webhook, subject? }`    | A webhook's latest value about `subject`, or from messages with none                                            |
| `{ tool, args, every? }`   | A read-only MCP tool that doesn't ask first, every `every` ms (default 10 seconds, at least 2, at most an hour) |

- An update is `{ value, at }`, the whole value and when it took it, or `{ problem }` while it's unknown. A value follows a problem once there is one again.
- JSON text arrives parsed; any other text is a string.
- Everyone watching a source shares one subscription or poll, monitors' included, and it stops when the last one leaves.
- A polled tool is also read at once after any call to a tool on its server that isn't read-only, so a change made through Familiar shows straight away.
- Switching a connection or webhook off for the Familiar turns its values into a problem at once.

## Images

Pass `images: { processor }` to take them: `createNodePhotonImages()` from `@familiar-ai/core/node`, or `createCloudflarePiImages()` from `@familiar-ai/cloudflare/images`. `maxPixels` refuses larger images before decoding; default 40 million.

`images.upload(bytes)` prepares an image (upright, at most 1568 pixels on its longest side) and stores it, returning an `ImageRef`, `{ id, mimeType, width, height }`. It rejects with an `ImageError` whose `code` is `unsupported`, `too-large`, `unreadable` or `unavailable`, for your host to word. Post the IDs with the message; `post` throws `ImageError` `missing` for one that isn't stored. An upload no message claims is removed after a day.

A reply carries the images its tools return with MCP's `audience` annotation naming `user`, in its `images`; its `messages` hold none.

An image a tool returns is shrunk to the model's limits before it's kept. One that can't be read, or that takes a result past 6 MB of images, is left out, and the Familiar is told. Without `images`, only the 6 MB limit applies.

Only the Familiars a message is delivered to see its images. Others, and memory, see how many there were.

## Files

Pass `files`, a `FileStore` of your own: `save(name, bytes)` keeps a file and answers a `FileRef`, `{ id, name, size }`, and `open(id)` gives it back with its `bytes`. Make IDs unguessable, since any Familiar shown one can use it, and choose the place and the kept name yourself. You decide how long to keep files; messages keep the name and size after.

`files.upload(name, bytes)` takes an async iterable and rejects with a `FileError` whose `code` is `too-large`, `full` or `unavailable`. Post the IDs with the message; `post` throws `FileError` `missing` for one that isn't kept.

`files.open(id)` gives back a kept file with its `bytes`, or `undefined`.

A tool gives the person a file with [`familiar(context).attachFile`](/familiar/reference/plugins/#familiarcontext). The reply carries it in its `files`, posted when the run ends: one that's stopped, fails or stays quiet shows none.

Familiars see each file's name, size and ID, never its bytes. The computer plugin's [`import_file`](/familiar/build/computers/#imports) takes the ID.

## Types

`Author` is `{ id, name }`, both non-empty. `id` is stable and yours. `name` is captured when each message is posted.

| Limit                                   | Value    | Bounds                                                             |
| --------------------------------------- | -------- | ------------------------------------------------------------------ |
| `MESSAGE_LIMITS.text`                   | 128,000  | Characters of a message or note. May be empty with images or files |
| `MESSAGE_LIMITS.authorId`, `authorName` | 256, 128 | Characters of an `Author`                                          |
| `MESSAGE_LIMITS.requestId`              | 128      | Characters. Unique per author                                      |
| `IMAGE_LIMITS.count`                    | 10       | Images per message                                                 |
| `IMAGE_LIMITS.upload`                   | 20 MB    | Bytes an upload may be before it's prepared                        |
| `FILE_LIMITS.count`                     | 10       | Files per message                                                  |
| `FILE_LIMITS.bytes`                     | 256 MB   | Bytes of a file                                                    |
| `SCHEDULE_LIMITS.prompt`                | 2,000    | Characters of a schedule's prompt                                  |
| `SCHEDULE_LIMITS.repeat`                | 256      | Characters of a repeat's cron expression                           |

A message outside these throws `MessageError`, posting nothing.

A repeat is a five-field cron expression in the workspace's time zone, read by [Croner](https://croner.56k.guru/), such as `0 7 * * 1-5` for 07:00 on weekdays. It runs at most hourly: closer occurrences are skipped.

**MCP.** One connection is one session under one account, shared by every Familiar that uses it. For separate accounts, add separate named connections. `mcp.add` saves any well-shaped server and connects through `mcpFetch` or `mcpStdio`, which decide what's allowed. One that fails shows `{ type: 'failed', error }` in `connections.list()`; an HTTP server missing its bearer token shows `needs-auth`. A server's tools are offered on every request, or, in code mode, called from scripts; `mcp.setMode` chooses, and unset picks code mode for servers heavier than `AUTO_CODE_TOKENS`. `mcp.setTransport` changes how a server is reached and keeps everything else, except that its token is deleted unless the server still takes one at the same origin.

Every type and error named on this page is exported from `@familiar-ai/core`. The `schema` namespace re-exports the pinned `@earendil-works/pi-schema`, including `schema.obj`, `schema.str`, `schema.opt` and `schema.oneOf`.
