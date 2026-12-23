---
title: Give Familiars computers
description: Add a computer in Docker to a workspace you host on Node, so Familiars can use a browser and a shell.
---

A computer gives a Familiar its own browser and shell, so it can use a website as a person would or run a program. `@familiar-ai/computer` runs each Familiar's computer in Docker on the workspace's machine, as two containers: the computer itself, and its browser, which the computer can't reach. The installed daemon includes it already; this page is for a workspace you host on Node, such as the [Node server example](/familiar/examples/node-server/).

```sh
npm install @familiar-ai/computer
```

## Add the plugin

The process must be able to run `docker`. Then add the plugin, and turn it on for each Familiar that should have a computer:

```ts
import { computer } from '@familiar-ai/computer'
import { dockerHost } from '@familiar-ai/computer/docker'

const workspace = await openWorkspace({
  // …
  plugins: [computer({ host: dockerHost() })],
})

await workspace.familiars.create({
  name: 'Ada',
  capabilities: { plugins: ['computer'] },
})
// Later: familiar.setCapabilities({ plugins: [] }) turns it off
```

The host downloads the image (about 440 MB, 1.7 GB unpacked) in the background when the workspace opens, and removes old versions once it's ready.

Turning the plugin off for a Familiar, or removing the Familiar, deletes its computer, its browser and their disks. Confirm first in your UI.

## The tools

- `browser_snapshot`, `browser_screenshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_key`, `browser_scroll`, `browser_click_at`: Chromium, mostly by element refs from the snapshot, on `http` and `https` pages only
- `browser_upload`: gives a page a file from the computer, smaller than 50 MiB
- `browser_download`: copies a file the browser downloaded to the computer's `~/Downloads`
- `screen_screenshot`, `screen_click`, `screen_type`, `screen_key`, `screen_scroll`: any app on the desktop, by pixel. The desktop starts at 1280×800.
- `run_command`: a shell command in its home directory, for up to 10 minutes
- `read_file`, `write_file`: text files
- `send_file`: gives the person a file. See [Files for the person](#files-for-the-person).
- `export_file`: copies a file to the host, for other tools. See [Exports](#exports).
- `import_file`: copies in a file a person sent. See [Imports](#imports).
- `saved_logins`, `request_login`, `sign_in`: see [Saved logins](#saved-logins)

The tools that only look (`browser_snapshot`, `browser_screenshot`, `screen_screenshot`, `read_file`), `send_file`, `export_file`, `import_file`, `browser_download`, `browser_navigate` and `browser_scroll` run at once. The rest ask the person first. Keep that default wherever your UI can answer approvals: without it, nobody approves what the Familiar submits, posts, buys or downloads.

While a [background job](/familiar/reference/core/#background-jobs) runs, only the job can act on the computer. The chat can still use the tools that only look, `send_file` and `export_file`.

## Files for the person

`send_file` attaches a file from the computer to the Familiar's reply, with a button to download it. The daemon keeps it with the files people send, for 30 days. After that the message still shows its name, and the Familiar can send it again while it's on the computer. It needs the same `files` as [`import_file`](#imports).

## Exports

`export_file` copies a file off the computer so other tools, such as a local MCP server, can use it. The daemon keeps each copy for a day in `exports` in its data directory, up to 256 MB a file and 2 GB in all. In your own workspace, pass `computer({ host, exports })` with a `save(name, bytes)` that stores the file and answers where; without it the tool isn't offered. Both come from the computer, so limit the size and never use the name as a path.

Any MCP server a Familiar can use may be given an exported file. Treat it as untrusted there.

## Imports

`import_file` copies a file sent in a message to the computer's `~/Downloads`, never replacing one there. The daemon keeps files sent in chat, either way, for 30 days in `files` in its data directory, up to 256 MB a file and 2 GB in all. In your own workspace, pass the same [`FileStore`](/familiar/reference/core/#files) as the workspace's `files` and as `computer({ host, files })`; without it neither `import_file` nor `send_file` is offered.

## Sleep, wake and limits

There's nothing to start or stop. A computer starts on its Familiar's first call and sleeps after 15 minutes without one, keeping its home directory. Programs it left running stop, and the next result says so. Its browser starts and sleeps separately, keeping its sign-ins but not its open pages or downloads.

| `dockerHost` option | Default   | Meaning                                                         |
| ------------------- | --------- | --------------------------------------------------------------- |
| `idleMs`            | 15 min    | How long before a computer sleeps                               |
| `maxComputers`      | 10        | Most computers this host makes. Pass a function to read it live |
| `hostId`            | `default` | Names its containers. Give each workspace on one engine its own |

Each computer may use 4 GB of memory, 2 CPUs and 512 processes, and its browser 3 GB, 2 CPUs and 512 processes besides. Disk isn't capped. `maxComputers` counts Familiars, not containers.

## Isolation

Neither container has a network of its own. Their only way out is a proxy that refuses private and reserved addresses, such as your LAN, tailnet, loopback and the host machine's own addresses. They can't reach each other either, so the computer's shell has no way to the browser's sessions, and the browser none to the computer's files. Two things stay reachable: ports forwarded through your router's public address, and a remote Docker engine's public addresses.

## Status, screen and take-over

The plugin serves these under `/plugins/computer/familiars/:familiar`, all needing `plugins.computer` in your `allow`:

- `GET …/status`: `running` (with the parts that are `awake`, `desktop` and `browser`), `asleep`, `setting-up` (image downloading), `none`, or `unavailable` with a `reason`, such as no Docker or the cap reached.
- `GET …/screen`: a WebSocket of the display as VNC (RFB) bytes, for a viewer such as [noVNC](https://novnc.com) in view-only mode. It never wakes the computer, and closes when it sleeps.
- `GET …/control`: a WebSocket that takes over the computer, for a sign-in or a CAPTCHA. It wakes the computer and sends `held` once you have control.

Both WebSockets are for the desktop, or with `?part=browser`, the browser. The two are watched and taken over separately.

WebSocket routes need your runtime's Hono `upgradeWebSocket` passed to `createHttpApi`; without it they answer 501.

While you hold control:

- Answer the server's `ping`, sent every 5 seconds, with any message. A socket silent for 15 seconds hands control back.
- One person at a time. A second take-over is closed with code 4000.
- The Familiar's actions there wait, then tell it to look again. Its looks at the browser wait too, as you may be typing a password. Other reads still run.
- Send input to the screen socket only while you hold control. This is coordination, not security.

## Saved logins

A Familiar can sign in to websites with logins saved for it, one per site and username:

- `saved_logins` lists sites and usernames, never passwords.
- `request_login` asks the person for a login in a private form. It goes to the plugin, which keeps it in your `secrets` store, and never into the chat.
- `sign_in` fills a saved login and submits it, asking first. It fills only where the page, frame and form target all match the saved origin exactly.

Your settings UI can manage them with `GET`, `PUT` and `DELETE …/logins`. They need a `secrets` store in `openWorkspace`, or the routes answer 503.

Once a saved password is filled in, the browser tools can't see or use that page until it's replaced, so a "show password" button reveals nothing. The Familiar carries on in a new tab. If the login needs you, such as for a code, take over the browser and finish it.

**The trust boundary.** The Familiar never gets a saved password or the browser's cookies, not even through its shell. But once signed in, it can do whatever the account allows, such as creating an API token. Save a login only where you'd let the Familiar use the account, and prefer accounts made for it. The site is trusted too: it could show the password on a later page. If you hand back with a password you typed still filled in, that page is hidden the same way. One you've made visible with a "show password" button may be missed, so hide it or leave the page first.

## Limits

- Docker only. Cloudflare and browser workspaces can't have computers yet.
- Verified with Docker Engine on Linux and Docker Desktop on Apple Silicon. Windows hasn't been verified.
- The image is published for `linux/amd64` and `linux/arm64`.
