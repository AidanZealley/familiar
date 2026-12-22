---
title: Cards
description: Live readings and controls that a Familiar puts in the chat.
---

A Familiar can answer with a small card: a room's lights and temperature, a print's progress, or your shopping list. It stays up to date while you look at it, and its controls work without another message.

Ask for one: "show me a card for the living room".

## Switch it on

New Familiars have **Cards** switched on. For one you made before cards existed, turn it on in the Familiar's **Tools** settings.

A card uses only what its Familiar already can: tools and resources from its [connections](/familiar/use/tools-and-connections/), and its [webhooks](/familiar/use/webhooks/). It reads each of them as it changes, or every few seconds for a tool.

## Using one

- **A tap runs the tool straight away**, with no model and no message. The control moves at once, and moves back if it didn't work.
- **The line under the card** says whether it's live, or what went wrong. If it's cut short, tap it for the rest.
- **A tool set to ask first** asks on that line, with **Approve** and **Decline**. Tap the question to see the whole call. See [Asking before a tool runs](/familiar/use/tools-and-connections/#asking-before-a-tool-runs).
- **Your Familiar knows what you did** the next time you message it.

A card follows its sources only while it's on screen. Opened again later, it shows how things are then, not how they were. If a connection has gone or been switched off, the card says so.

Switching **Cards** off stops new ones. Those already in the chat keep working.

## Home Assistant

Lights, switches and sensors work well when Home Assistant sends their states to a [webhook](/familiar/use/webhooks/) and its MCP server gives the Familiar the tools to change them. Home Assistant's own `GetLiveContext` tool answers with text rather than JSON, so a card can't follow it.
