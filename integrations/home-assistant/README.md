# Persistent for Home Assistant

Connects [Persistent](https://persistent.dynamic-solutions.ca), the reminder app that keeps nagging until you confirm a reminder is done, to Home Assistant.

**Triggers:** run automations when a reminder fires, fires again after a snooze, escalates, is marked done or is snoozed, and when a reminder is created, edited or deleted. Each event carries the reminder's title, notes, checklist and medicines.

**Actions:** create a reminder from an automation (now, at a time, or in some minutes, optionally as an alarm), and mark a reminder done or snooze it, for example from an NFC tag on the pill bottle.

**Status:** a sensor counting the reminders that need attention now, and one for the latest of them.

Reminders shared with you or assigned to you are included, exactly as in the app.

## Requirements

- Home Assistant 2025.1.0 or later, with the **My Home Assistant** integration enabled (it is part of `default_config`, so most installations already have it).
- A Persistent account, on Persistent 0.36.0 or later.

Home Assistant connects out to Persistent, so it needs no port forwarding or remote access.

## Installation

### HACS (recommended)

1. In HACS, open the menu and choose **Custom repositories**.
2. Add this repository with the type **Integration**.
3. Install **Persistent**, then restart Home Assistant.

### Manual

Copy `custom_components/persistent` into your Home Assistant `config/custom_components/` folder, then restart Home Assistant.

## Setup

1. In Home Assistant, go to **Settings**, **Devices & services**, **Add integration**, and search for **Persistent**.
2. Sign in to Persistent in the window that opens and choose **Allow**.

To disconnect, remove the integration, or disconnect Home Assistant under **Settings**, **Account**, **Connected apps** in Persistent; Home Assistant then asks you to sign in again.

## Automations

The **Reminders** event entity changes on every reminder event. Trigger on it and check the event type:

```yaml
triggers:
  - trigger: state
    entity_id: event.persistent_reminders
conditions:
  - condition: template
    value_template: "{{ trigger.to_state.attributes.event_type == 'fired' }}"
actions:
  - action: notify.living_room_tv
    data:
      message: '{{ trigger.to_state.attributes.title }}'
```

Event types are `fired`, `refired`, `escalated`, `completed`, `snoozed`, `created`, `updated` and `deleted`. Firing events also carry `firing_id`, which `persistent.complete` and `persistent.snooze` accept; they also accept a `reminder_id` to act on everything that reminder has waiting.

Events that happen while Home Assistant is offline or restarting are not replayed; the sensors catch up when it reconnects.

## Issues

Report problems in this repository's issues. Include the integration and Home Assistant versions, and a diagnostics download from the integration's menu, which leaves out tokens and reminder contents.
