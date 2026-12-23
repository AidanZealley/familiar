---
title: Settings and maintenance
description: Familiar's commands, settings file, data location, updates and removal.
---

## Commands

```sh
familiar             # Guided setup, or resume it
familiar status      # Name, version, service status, URLs and the plugins folder
familiar rename      # Change the assistant's name. Pass the new name or answer the prompt
familiar sign-in     # Sign in with ChatGPT from the terminal
familiar restart     # Restart the service, such as after changing your plugins
familiar logs        # Follow the service logs
familiar snapshot    # Save everything Familiar knows as one file
familiar snapshots   # List the snapshots
familiar restore     # Go back to a snapshot, by its name or file
familiar update      # Update and restart. --main or --release switches source
familiar uninstall   # Remove the service, keeping your data
familiar serve       # Run in the foreground instead of as a service
```

## Settings

Settings live in `settings.json` in the data directory:

```json
{
  "name": "Willow",
  "owner": "Aidan",
  "port": 4317
}
```

- `name` is the assistant's name.
- `owner` is the name your messages carry until you change it in the web app. Familiar reads it the first time it starts; after that, your name is the one you set. It defaults to `owner`.
- `port` is where Familiar listens. It defaults to `4317`.

Environment variables override the file: `FAMILIAR_NAME`, `FAMILIAR_OWNER`, `FAMILIAR_PORT`, `FAMILIAR_MODEL` for the default ChatGPT chat and memory model until you choose others in **Settings › Models**, and `FAMILIAR_DATA_DIR` for the data directory. Restart the service after changing either.

Dates and reminders use the computer's time zone when Familiar starts. Restart it after you change time zones.

The **Settings** menu in the web app switches between light, dark and system appearance.

### Model providers

Connect model providers in **Settings › Providers**. Sign in to ChatGPT for OpenAI's models, or enter an API key for Anthropic, Google, xAI or OpenRouter (for open-weight models such as DeepSeek, Kimi, GLM, MiniMax and Qwen). Familiar offers a newly connected provider's models from its next start, so restart it when Settings asks (or `familiar restart`). While you're signed in to ChatGPT its models come first and stay the default; otherwise the first provider with a key does, until you choose another in **Settings › Models**. With nothing connected, Familiar offers ChatGPT's models, which work as soon as you sign in. A chat whose Familiar needs the ChatGPT sign-in links to Providers when it's missing or stops working.

### Voice

**Settings › Voice** adds a microphone to the composer, which types what you say. Choose where speech goes:

- **OpenRouter** uses the OpenRouter key in **Settings › Providers**, with xAI's speech models.
- **Your own service** is anything with OpenAI's audio API, such as Speaches, at its address, with a token if it asks for one.

**Test** says a sentence and listens to it, so you hear about a wrong key or address before you need it. Your Familiars' names are sent with each recording so they're spelled right.

Each Familiar's **Profile** then has a **Voice**, chosen from the service's voices with a sample of each, and the button beside a reply's time reads it aloud in that voice. Your own service lists its voices at `GET /audio/voices`, as `[{ "id": "…", "name": "…" }]`; without that, it speaks in its default. Home Assistant's voice satellites ask for raw `pcm` audio as well as `mp3`.

Through a Home Assistant voice satellite, say you want to talk something over, as in "ask Printy if we can chat about filament", and it listens again after each reply without its wake word. Say you're done, or stay quiet, to finish. This needs a **Decision model** in **Settings › Models**.

If you reach the wrong Familiar, it offers to pass your words on. Say yes, and the right one answers aloud, and keeps the conversation.

A [display](/familiar/use/displays/) in the same area as the satellite turns to whoever answers, and what you say next goes to them.

Recordings go to that service and its providers; Familiar keeps none. The microphone needs the web app's HTTPS address, or the computer Familiar runs on. `FAMILIAR_VOICE_URL`, with `FAMILIAR_VOICE_TOKEN`, sets your own service from the environment instead, as a development daemon might.

### Usage and context

**Usage**, above Settings in the sidebar, shows what your Familiars' model calls cost over a day, week, month or quarter, by model, Familiar and kind, and lists every request. Costs are the model catalogue's prices, so on a subscription login they show what the API would charge, not your bill. Compaction summaries have no time, so their spend appears only in the lifetime total.

A Familiar's **Context** settings show what each request carries, against where its model compacts. The gap between the estimated parts and the last request's measured input is mostly recall notes.

## Your data

| Platform | Data directory                           |
| -------- | ---------------------------------------- |
| Linux    | `~/.local/share/familiar`                |
| macOS    | `~/Library/Application Support/Familiar` |
| Windows  | `%LOCALAPPDATA%\Familiar`                |

It holds the conversation, memory, logins and keys, notification subscriptions, [your own plugins](/familiar/use/extend/) and portraits. Keep it private. The service runs in it too, so files a tool writes to its working folder survive updates.

### Stored credentials

Familiar encrypts connection keys in `secrets.json`, your ChatGPT login and API keys in `auth.json`, and the voice setting in `voice.json`, under a `vault.key` it creates beside them.

Keep `vault.key` with the files. Without it they can't be read: delete them, then sign in and enter your keys again. [Snapshots](#snapshots) include it. Encryption protects copied files, not a machine someone controls, and the conversation itself isn't encrypted.

### Portraits

Each Familiar starts with a pixel character generated from its ID. Its settings' **Profile** changes it to its initial, another character, or one of your own images.

Your own images go in the `avatars` folder in the data directory. Each is a 64×32 PNG: two 32×32 frames, the first shown at rest, alternating while the Familiar replies. The file's name is the portrait's name.

## Snapshots

A snapshot is one file holding everything Familiar knows: chats and the images in them, memory, schedules, monitors, settings, logins, keys, notification subscriptions, displays, your plugins and portraits.

Familiar takes one each night at about 03:00, or as soon as it's running again after that, and keeps the last seven. **Settings › Snapshots** lists them all, takes one now, and restores or deletes any. If a nightly one fails, that page says why, and Familiar tries again every hour. Restoring there works only for an installed Familiar running as its service.

The same in a terminal, at any time, even while Familiar is replying:

```sh
familiar snapshot
familiar snapshots
familiar restore 2026-12-23-150405123-manual
```

Restoring says what you'll lose and asks first. It then stops Familiar, saves what you have now as another snapshot, puts the old data back and starts Familiar. If Familiar doesn't answer, your current data goes back. To undo a restore, restore the snapshot it made; the last three of those are kept. Your own stay until you delete them.

Not included:

- **Familiars' computers and browsers**, with the files and sign-ins on them. Restoring a snapshot from before a Familiar or its computer was added deletes that computer for good.
- **Files sent in chats or exported from computers**, which Familiar deletes after 30 days and a day.
- **`node_modules` and links inside your plugins folder**, and anything else tools wrote to the data directory. A restore leaves them where they are.

A snapshot made by a newer version than the one installed is refused, as its data may have changed shape. Update first. This compares when each version was built, which source checkouts and versions from before snapshots don't record, so those aren't checked.

Only restore snapshots you trust. One brings back its plugins, which Familiar runs as you. If your plugins folder is a link, a restore changes the files where it leads.

### Backing up

Snapshots are in `snapshots` in the data directory, so on their own they don't survive a dead disk. Have your backup system copy that folder. Leave out the rest of the data directory: a copy of the database taken while Familiar runs can miss your newest messages.

:::caution
Anyone with a snapshot can read your chats and unlock your logins. Keep backups of them encrypted, or somewhere only you can reach.
:::

### Moving to a new machine

1. On the old machine, run `familiar uninstall`, which keeps your data, then `familiar snapshot`. Two running copies would both send your reminders.
2. [Install Familiar](/familiar/use/install/) on the new one and copy the file across.
3. Run `familiar restore <file>`.

Familiars' computers start empty. Schedules follow the new machine's time zone, and one that came due in between runs once, late. Its address may change, so turn notifications on again in each browser and update anything that calls your webhooks. MCP servers that run a command need that command installed.

## Updates and removal

`familiar update` installs the newest version from the same source, a release or a build of `main`, and restarts. `familiar status` shows which. `--main` and `--release` switch source; switching back to releases installs the latest release even if it's older than your build.

**Settings › Updates** in the web app does the same and follows Familiar through the restart. It works only for an installed Familiar running as its service.

A failed download leaves Familiar running, and a failed install starts it again on the old version. If an interrupted update leaves it unable to start, run the install script again.

Once Familiar has stopped, an update saves your data as a [snapshot](#snapshots), or is cancelled if it can't. If the new version doesn't answer within about 30 seconds, the old version and your data from before both go back. What the new version left is kept as a snapshot too, ending in `failed-update`. The last three from before updates are kept.

If a new version starts but turns out to be bad, install the one you had, then restore the snapshot from before the update. Its version is in `familiar snapshots`:

```sh
curl -fsSL https://github.com/AidanZealley/familiar/releases/latest/download/install.sh | FAMILIAR_VERSION=v0.6.0 sh
familiar restore 2026-12-23-150405123-before-update
```

The old version may not start until you restore, as it can't always read what the new one changed. You lose what was said since the update. Builds of `main` install the same way, but only the newest 10 stay available.

`familiar uninstall` removes the background service and the Tailscale address. Your data directory stays where it is.
