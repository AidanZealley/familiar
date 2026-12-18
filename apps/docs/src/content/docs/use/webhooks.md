---
title: Webhooks
description: Let other apps tell Familiar when something happens.
---

A webhook is a URL another app can call to tell Familiar when something happens. Familiars can then watch for it with a [monitor](/familiar/use/monitors/) and let you know.

## Add one

1. Open **Settings › Webhooks** and choose **Add webhook**. Name it after the app you're connecting.
2. Copy its URL into the app.
3. Switch it on in the **Tools** settings of each Familiar that should use it. New webhooks start off.
4. Ask that Familiar: "tell me when a build fails".

The webhook's page shows the last message it got, so you can check that it works. Let the app send one before you ask, so the Familiar can see what its messages look like.

Anyone with the URL can send messages, so keep it private. If it gets out, remove the webhook and add another. Removing a webhook also ends the monitors that watch it.

### Which address

The URL uses the address you have Familiar open at. At `localhost`, only the same computer can reach it, so open Familiar at its LAN or tailnet address for another device. A service on the internet, such as GitHub, needs a public address. Make only `/api/webhooks/` public, as the rest of Familiar has no password.

## A script

Send any JSON, up to 64 KiB:

```sh
curl https://familiar.example/api/webhooks/TOKEN \
  -H 'Content-Type: application/json' \
  -d '{"job":"backup","state":"finished"}'
```

The examples below leave out the address: use the URL you copied.

## GitHub

In the repository, open **Settings › Webhooks › Add webhook**:

- **Payload URL**: the webhook's URL
- **Content type**: `application/json`
- **Events**: only those you want, such as **Workflow runs**

Then ask: "tell me when a workflow run on main fails". GitHub's larger messages, such as a push of many commits, can be over 64 KiB and are refused.

## Uptime Kuma

Under **Settings › Notifications**, set up a notification:

- **Notification Type**: Webhook
- **Post URL**: the webhook's URL
- **Request Body**: Preset - application/json

Switch it on for the monitors you want, then ask: "tell me when a site goes down".

## Home Assistant

Add a command to `configuration.yaml`, which sends an entity's new state. `subject` says which entity it's about, so Familiar keeps the latest of each:

```yaml
rest_command:
  tell_familiar:
    url: 'THE_WEBHOOK_URL'
    method: post
    content_type: application/cloudevents+json
    payload: >-
      {{ {
        'specversion': '1.0',
        'id': id,
        'source': 'home-assistant',
        'type': 'state',
        'subject': entity,
        'data': { 'state': state, 'name': name }
      } | to_json }}
```

Then call it from an automation that lists the entities to send:

```yaml
automation:
  - alias: Tell Familiar
    triggers:
      - trigger: state
        entity_id:
          - sensor.washing_machine_state
          - binary_sensor.freezer_door
        to:
    actions:
      - action: rest_command.tell_familiar
        data:
          id: '{{ trigger.to_state.context.id }}'
          entity: '{{ trigger.entity_id }}'
          state: '{{ trigger.to_state.state }}'
          name: '{{ trigger.to_state.name }}'
```

Restart Home Assistant, then ask: "tell me when the washing machine finishes".

## Events and values

A `POST` says something happened. A `PUT` only updates the latest value, such as a state sent again after a restart, and never sets off a "when" monitor. The [HTTP reference](/familiar/reference/http/#sending-to-a-webhook) has the details.
