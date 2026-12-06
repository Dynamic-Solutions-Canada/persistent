"""The integration's view of an account: its reminders and the firings that need attention.

Pure data handling, kept apart from Home Assistant so it tests on its own. The
coordinator owns one ``AccountState`` and applies each stream event to it with
``apply_event``; a full refetch replaces it with ``AccountState.from_api``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# Firing statuses that still need attention, as in the app's Current list.
ACTIVE_STATUSES = frozenset({"FIRED", "ESCALATED", "SNOOZED"})
# Of those, the ones nagging right now (a snoozed firing is waiting).
NAGGING_STATUSES = frozenset({"FIRED", "ESCALATED"})


@dataclass
class AccountState:
    """Reminders by id and active firings by id, as Persistent last reported them."""

    reminders: dict[str, dict[str, Any]] = field(default_factory=dict)
    firings: dict[str, dict[str, Any]] = field(default_factory=dict)

    @classmethod
    def from_api(
        cls, reminders: list[dict[str, Any]], firings: list[dict[str, Any]]
    ) -> AccountState:
        """Build the state from ``GET /reminders`` and ``GET /firings``."""
        return cls(
            reminders={reminder["id"]: reminder for reminder in reminders},
            firings={
                firing["id"]: firing
                for firing in firings
                if firing.get("status") in ACTIVE_STATUSES
            },
        )

    def nagging(self) -> list[dict[str, Any]]:
        """Firings nagging now, newest first."""
        return sorted(
            (f for f in self.firings.values() if f.get("status") in NAGGING_STATUSES),
            key=lambda firing: firing.get("scheduledFor") or "",
            reverse=True,
        )

    def firing_ids_for_reminder(self, reminder_id: str) -> list[str]:
        """Ids of the active firings of one reminder, for actions given a reminder id."""
        return [
            firing_id
            for firing_id, firing in self.firings.items()
            if firing.get("reminderId") == reminder_id
        ]


def apply_event(state: AccountState, event: dict[str, Any]) -> bool:
    """Apply one stream event to ``state``.

    Returns whether the state changed. ``hello``, ``resync`` and unknown events
    change nothing here; the coordinator refetches for them.
    """
    kind = event.get("type")

    if kind in ("reminder.created", "reminder.updated"):
        reminder = event["reminder"]
        state.reminders[reminder["id"]] = reminder
        return True

    if kind == "reminder.deleted":
        reminder_id = event["reminderId"]
        state.reminders.pop(reminder_id, None)
        for firing_id in state.firing_ids_for_reminder(reminder_id):
            state.firings.pop(firing_id, None)
        return True

    firing = event.get("firing")
    if not isinstance(firing, dict):
        return False

    # A firing's reminder snapshot is the freshest copy of that reminder too.
    reminder = firing.get("reminder")
    if isinstance(reminder, dict):
        state.reminders[reminder["id"]] = reminder
    if firing.get("status") in ACTIVE_STATUSES:
        state.firings[firing["id"]] = firing
    else:
        state.firings.pop(firing["id"], None)
    return True


def event_attributes(event: dict[str, Any]) -> dict[str, Any]:
    """The attributes an event entity exposes for one stream event, flat for templates."""
    firing = event.get("firing")
    if isinstance(firing, dict):
        reminder = firing.get("reminder") or {}
        return {
            **_reminder_attributes(reminder),
            "firing_id": firing.get("id"),
            "status": firing.get("status"),
            "scheduled_for": firing.get("scheduledFor"),
            "snoozed_until": firing.get("snoozedUntil"),
        }
    reminder = event.get("reminder")
    if isinstance(reminder, dict):
        return _reminder_attributes(reminder)
    return {"reminder_id": event.get("reminderId")}


def _reminder_attributes(reminder: dict[str, Any]) -> dict[str, Any]:
    return {
        "reminder_id": reminder.get("id"),
        "title": reminder.get("title"),
        "notes": reminder.get("notes"),
        "type": reminder.get("type"),
        "checklist": [
            {"text": item.get("text"), "checked": item.get("checked", False)}
            for item in reminder.get("checklist", [])
        ],
        "medications": list(reminder.get("medications", [])),
        "shared": reminder.get("shared", False),
    }
