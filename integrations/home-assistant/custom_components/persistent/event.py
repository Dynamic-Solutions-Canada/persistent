"""One event entity per account: its event types are the stream's reminder events.

Automations trigger on it with the event type (``fired``, ``completed`` and so on)
and read the reminder's contents from its attributes.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.event import EventEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import EVENT_TYPES
from .coordinator import PersistentConfigEntry, PersistentCoordinator
from .entity import account_device
from .model import event_attributes


async def async_setup_entry(
    hass: HomeAssistant,
    entry: PersistentConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Add the account's reminder event entity."""
    async_add_entities([PersistentReminderEvent(entry.runtime_data)])


class PersistentReminderEvent(EventEntity):
    """Fires for each reminder event Persistent sends."""

    _attr_has_entity_name = True
    _attr_translation_key = "reminders"
    _attr_event_types = list(EVENT_TYPES)

    def __init__(self, coordinator: PersistentCoordinator) -> None:
        self._coordinator = coordinator
        self._attr_unique_id = f"{coordinator.account_id}_reminders"
        self._attr_device_info = account_device(coordinator)

    async def async_added_to_hass(self) -> None:
        """Start receiving stream events."""
        await super().async_added_to_hass()
        self.async_on_remove(
            self._coordinator.async_add_event_listener(self._handle_event)
        )

    @callback
    def _handle_event(self, event: dict[str, Any]) -> None:
        event_type = str(event.get("type", "")).removeprefix("reminder.")
        if event_type not in EVENT_TYPES:
            return
        self._trigger_event(event_type, event_attributes(event))
        self.async_write_ha_state()
