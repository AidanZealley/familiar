---
title: Monitors
description: Let a Familiar keep an eye on something and tell you when it happens.
---

A monitor is a condition on a value a Familiar can read, such as "the dehumidifier tank is full". When the condition becomes true, the Familiar posts a notice in the room the monitor was made in.

A monitor reads one of these:

- a connection's read-only tool, checked once a minute
- an MCP resource the server sends updates for, which arrive as they happen
- a webhook source that pushes values to Familiar (see [Monitors and sources](/familiar/reference/http/#monitors-and-sources))

## Ask for one

Ask in plain words: "tell me when the washing machine finishes" or "let me know if the freezer goes above -10 °C". The Familiar checks what its tools return, makes the monitor, and posts a **Watching** card that says what it will keep an eye on.

A monitor can stop by itself. Say "just this once" to end it after its first notice, or "until Friday" to end it at a time.

## Suggested monitors

A Familiar with something to read can also suggest a monitor without being asked. Ten minutes after a conversation goes quiet, it looks at what people said since its last look. If someone clearly cares about something it can read, such as a tank that keeps filling overnight, it sets up a monitor and posts a **Watching** card.

It never makes one for:

- a request it already carried out, such as "turn the light off"
- a question about how something is now
- something it already watches, or that you stopped

If its condition is already true when it's made, it waits for the next time instead of telling you what you just said. A suggested monitor has no action buttons. It only checks a tool once a minute when that tool's server runs on your computer or network; for anything else it uses resources or webhooks.

## Notices

A notice card shows the monitor's title, what happened and the values that set it off. Some notices from monitors you asked for include action buttons, such as **Empty it**.

Each monitor has a proactivity level:

- **Quiet**: the notice appears in the room, with no notification.
- **Notify**: the notice also goes to your devices as a notification.
- **Follow-up**: like notify, and if the condition still holds 15 minutes later, you're notified again.

Open a notice's menu to choose **See less**, which moves it down one level and can be undone. At quiet, See less asks whether to stop watching instead. **Stop watching** removes the monitor. You can also ask the Familiar to see less of one or to stop it.

## Stops last

A monitor you stop stays stopped. Neither a suggestion nor the Familiar will watch the same thing again until you ask for it again.

A monitor that ends by itself, after its first notice or at its time, isn't a stop, and neither is one removed because its connection or source went away.

## When a source goes quiet

If a monitor gets no value from its source, the Familiar posts a **No data** card that says when it last heard from it:

- a follow-up monitor after 5 minutes of silence, with a notification
- any other monitor after 24 hours, in the room only

Each silence is told of once. Ask the Familiar what it's watching to see each monitor's current values and whether a source is failing or still waiting for its first value.

## Proactive calls and usage

Setting up a suggested monitor, and deciding how to word a notice that depends on context, take model calls. A workspace makes at most 300 of these proactive calls a calendar month. Past that, notices still go out as written, and no new monitors are suggested.

Proactive calls show as **Proactive** on the **Usage** page.
