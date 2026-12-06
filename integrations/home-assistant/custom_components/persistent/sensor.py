"""Status sensors: how many reminders are nagging now, and the most recent one."""

from __future__ import annotations

from datetime import datetime

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from .coordinator import PersistentConfigEntry, PersistentCoordinator
from .entity import account_device


async def async_setup_entry(
    hass: HomeAssistant,
    entry: PersistentConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Add the account's status sensors."""
    coordinator = entry.runtime_data
    async_add_entities(
        [NaggingCountSensor(coordinator), LatestFiringSensor(coordinator)]
    )


class _PersistentSensor(CoordinatorEntity[PersistentCoordinator], SensorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator: PersistentCoordinator, key: str) -> None:
        super().__init__(coordinator)
        self._attr_translation_key = key
        self._attr_unique_id = f"{coordinator.account_id}_{key}"
        self._attr_device_info = account_device(coordinator)


class NaggingCountSensor(_PersistentSensor):
    """Firings nagging right now (fired or escalated, not snoozed)."""

    _attr_state_class = SensorStateClass.MEASUREMENT
    # The list changes with every firing; keep it out of the recorder's history.
    _unrecorded_attributes = frozenset({"reminders"})

    def __init__(self, coordinator: PersistentCoordinator) -> None:
        super().__init__(coordinator, "nagging")

    @property
    def native_value(self) -> int:
        return len(self.coordinator.data.nagging())

    @property
    def extra_state_attributes(self) -> dict:
        return {
            "reminders": [
                {
                    "firing_id": firing["id"],
                    "reminder_id": firing["reminderId"],
                    "title": firing["reminder"]["title"],
                    "status": firing["status"],
                }
                for firing in self.coordinator.data.nagging()
            ]
        }


class LatestFiringSensor(_PersistentSensor):
    """When the most recent nagging firing was due; its title in attributes."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, coordinator: PersistentCoordinator) -> None:
        super().__init__(coordinator, "latest")

    @property
    def native_value(self) -> datetime | None:
        nagging = self.coordinator.data.nagging()
        return dt_util.parse_datetime(nagging[0]["scheduledFor"]) if nagging else None

    @property
    def extra_state_attributes(self) -> dict:
        nagging = self.coordinator.data.nagging()
        if not nagging:
            return {}
        latest = nagging[0]
        return {
            "title": latest["reminder"]["title"],
            "firing_id": latest["id"],
            "reminder_id": latest["reminderId"],
        }
