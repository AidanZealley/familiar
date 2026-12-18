---
title: Monitors
description: Let a Familiar keep an eye on something and tell you when it happens.
---

A monitor is a condition on a value that's sent to a Familiar, such as "the dehumidifier tank is full". When the condition becomes true, the Familiar posts a notice in the room the monitor was made in.

A monitor only watches things that can tell Familiar when they change:

- an MCP resource the server sends updates for
- a webhook source that another app sends values to (see [Monitors and sources](/familiar/reference/http/#monitors-and-sources))

## Ask for one

Ask in plain words: "tell me when the washing machine finishes" or "let me know if the freezer goes above -10 °C". The Familiar makes the monitor and says it will let you know. The first card you see is the notice, when it happens.

If nothing can tell it what you ask about, it says so and offers a webhook or a scheduled check instead.

A monitor can stop by itself. Say "just this once" to end it after its first notice, or "until Friday" to end it at a time.

## Suggested monitors

A Familiar can also set up a monitor without being asked, if it has a webhook source that has had a message or a connection that offers resources. Ten minutes after a conversation goes quiet, it looks at what people said since its last look. If someone clearly cares about something it can watch, such as a tank that keeps filling overnight, it sets up a monitor and leaves one line in the room, such as "Spool is keeping an eye on the dehumidifier tank", with a **Stop** button.

It never makes one for:

- a request it already carried out, such as "turn the light off"
- a question about how something is now
- something it already watches, or that you stopped

If its condition is already true when it's made, it waits for the next time instead of telling you what you just said. A suggested monitor has no action buttons.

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

## When a resource goes quiet

If a monitor gets no value from a resource, such as when its connection is lost, the Familiar posts a **No data** card that says when it last heard from it:

- a follow-up monitor after 5 minutes of silence, with a notification
- any other monitor after 24 hours, in the room only

Each silence is told of once. Webhooks have no such card, as hearing nothing from one is normal. Ask the Familiar what it's watching to see each monitor's current values and whether a source is failing or still waiting for its first value.

## Proactive calls and usage

Setting up a suggested monitor, and deciding how to word a notice that depends on context, take model calls. A workspace makes at most 300 of these proactive calls a calendar month. Past that, notices still go out as written, and no new monitors are suggested.

Proactive calls show as **Proactive** on the **Usage** page.
