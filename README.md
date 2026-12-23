# Familiar

A personal AI assistant built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable), with one ongoing conversation, long-term memory, reminders and tools. Your conversation stays on your machine and resumes after restarts.

**[Website](https://aidanzealley.github.io/familiar/) · [Documentation](https://aidanzealley.github.io/familiar/docs/)**

## Install

macOS and Linux:

```sh
curl -fsSL https://github.com/AidanZealley/familiar/releases/latest/download/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://github.com/AidanZealley/familiar/releases/latest/download/install.ps1 | iex
```

The installer downloads Node if needed, asks for a name and starts Familiar in the background. Open the URL it prints, connect your ChatGPT subscription or a provider's API key, and chat. Optional [Tailscale](https://tailscale.com/download) access gives your other devices a private HTTPS URL.

This is one personal assistant per user, with no separate app login. Anyone who can reach its address controls the assistant and its tools, so keep it private. Linux and macOS have real-machine testing; Windows has CI coverage only. [Snapshots](https://aidanzealley.github.io/familiar/use/settings-and-maintenance/#snapshots) save everything it knows and restore it, here or on a new machine; updates don't take one for you yet.

## Packages

The npm packages let you embed Familiar in your own app. Installing a library doesn't install the daemon or UI.

| Part                                                              | Responsibility                                                        |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| [@familiar-ai/core](packages/core/README.md)                      | Portable assistant, memory, schedules, plugins and HTTP/SSE routes    |
| [@familiar-ai/client](packages/client/README.md)                  | Live client store, transcripts and optional React bindings            |
| [@familiar-ai/cloudflare](packages/cloudflare/README.md)          | SQLite Durable Object storage and alarm lifecycle                     |
| [Node daemon](apps/daemon/README.md)                              | Local storage, model providers, network policy, CLI and notifications |
| [Web app](apps/web/README.md)                                     | Chat, memory, schedules and Connections UI                            |
| [Cloudflare Worker example](examples/cloudflare-worker/README.md) | A Worker hosting one Familiar per name on Durable Objects             |
| [Docs site](apps/docs/README.md)                                  | This project's documentation                                          |
| [Examples](examples/README.md)                                    | Embedded task board and shared conversation                           |

Start building with [Your first Familiar](https://aidanzealley.github.io/familiar/build/first-familiar/).

## Developing

Use Node 24.19 or newer and the pnpm version in `package.json`:

```sh
pnpm install
pnpm dev
```

This runs a demo daemon with a scripted model and disposable in-memory storage, without sign-in or the installed assistant's data. Try `tool`, `memory`, `remind` or `slow` in chat. Only `pnpm dev:live` reaches the installed assistant.

Before opening a pull request, run the checks in the [development guide](https://aidanzealley.github.io/familiar/contribute/development/#checks), which also covers the rest. Local coding conventions are in [AGENTS.md](AGENTS.md).
