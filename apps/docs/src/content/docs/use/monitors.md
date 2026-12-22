---
title: Monitors
description: Let a Familiar keep an eye on something and tell you when it happens.
---

With a monitor, a Familiar keeps an eye on something for you. When it happens, the Familiar posts a notice in the room the monitor was made in.

A monitor only watches things that can tell Familiar when they change:

- a [webhook](/familiar/use/webhooks/) that another app sends messages to
- an MCP server that provides push updates, which its page in **Settings › Connections** says

Switch either on in the Familiar's **Tools** settings first.

## Ask for one

Ask in plain words: "tell me when the washing machine finishes" or "let me know if the freezer goes above -10 °C". The Familiar makes the monitor and says it will let you know. The first card you see is the notice, when it happens.

If nothing can tell it what you ask about, it says so and offers a webhook or a scheduled check instead.

The Familiar picks how to watch it from how you ask:

- "**When** a build fails" is an event: you get a notice each time. Repeats less than a minute apart share one notice. If the doorbell rings five times, the card updates to **5 times** a minute after the last ring.
- "**If** the freezer is above -10 °C" is a state: you get one notice when it becomes true, and the next once it has stopped and started again.

Two Familiars can watch the same sensor for different conditions. Quill can tell you when the washing machine finishes and Moss can tell you when it reports an error. If both would alert you for the same condition after the same length of time, only the first Familiar sets it up.

A monitor can stop by itself. Say "just this once" to end it after its first notice, or "until Friday" to end it at a time.

## Suggested monitors

A Familiar can start watching during a conversation without an explicit request. For example, you might mention that the dehumidifier tank keeps filling overnight. The Familiar needs a webhook that has received a message or a connection that offers a resource it can watch.

Ten minutes after the conversation goes quiet, the Familiar checks for anything it missed. If it sets up a monitor then, it leaves a line in the room such as "Spool is keeping an eye on the dehumidifier tank" with a **Stop** button.

It never makes one for:

- a request it already carried out, such as "turn the light off"
- a question about how something is now
- something it already watches, or that you stopped

If a condition is already true when the quiet-time check sets up a monitor, the Familiar waits for the next occurrence before telling you.

## Notices

A notice card shows the monitor's title, what happened and the values that set it off. Both requested and suggested monitors can include up to two action buttons, such as **Empty tank**. The action runs only when you press the button and confirm if prompted.

Each monitor has a proactivity level:

- **Quiet**: the notice appears in the room, with no notification.
- **Notify**: the notice also goes to your devices as a notification.
- **Follow-up**: like notify, and if it still holds 15 minutes later, you're notified again. Only for states, as an event is over once it has happened.

Open a notice's menu to choose **See less**, which moves it down one level and can be undone. At quiet, See less asks whether to stop watching instead. **Stop watching** removes the monitor. You can also ask the Familiar to see less of one or to stop it.

## Stops last

A monitor you stop stays stopped. Neither a suggestion nor the Familiar will watch the same thing again until you ask for it again.

For HTTP servers, **Listen for live updates** lets Familiar hear changes as they happen. It holds a connection to the server open all the time, which may increase costs on the connected service. [On Cloudflare](/familiar/build/cloudflare/#what-keeps-it-awake), where there are no monitors, it holds one only while someone is looking at a live value from that server. It starts off for new HTTP connections. Switching it off asks you to confirm how many monitors will be removed across all Familiars, if any. You can still use the server’s tools, including for pictures and buttons on other monitors.

When you switch off a connection or webhook in a Familiar’s **Tools** settings, Familiar asks you to confirm if this will remove any monitors. It shows how many that Familiar will lose. Switching the source back on won’t restore them.

A monitor that ends by itself, after its first notice or at its time, isn't a stop, and neither is one removed because its connection or webhook went away.

## When a resource goes quiet

If a monitor gets no value from a resource, such as when its connection is lost, the Familiar posts a **No data** card that says when it last heard from it:

- a follow-up monitor after 5 minutes of silence, with a notification
- any other monitor after 24 hours, in the room only

If the monitor requires a condition to hold for longer than that, Familiar waits that long before reporting missing data. Each silence is told of once. Webhooks have no such card, as hearing nothing from one is normal. Ask the Familiar what it's watching to see each monitor's current values and whether a resource is failing or still waiting for its first value.

## Proactive calls and usage

A monitor normally sends the notice written at setup. If the Familiar chose extra signals for context, such as whether you're home, its memory model can reword the notice using their values when it fires. It has no chat history or tools for this step. If the model is unavailable or the call fails, you get the original notice.

The default monthly allowance per workspace is 300 automatic setup steps and notice rewrites combined. After that, notices go out as written and automatic setup and suggestion checks pause until next month. Suggestion checks appear under **Decision** in Usage and don’t use the allowance.

Proactive calls show as **Proactive** on the **Usage** page.
