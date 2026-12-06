"""Base entity: every entity belongs to one device per Persistent account."""

from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo

from .const import BASE_URL, DOMAIN
from .coordinator import PersistentCoordinator


def account_device(coordinator: PersistentCoordinator) -> DeviceInfo:
    """The service device that groups an account's entities."""
    return DeviceInfo(
        identifiers={(DOMAIN, coordinator.account_id)},
        # A fixed name gives predictable ids such as event.persistent_reminders.
        name="Persistent",
        manufacturer="Dynamic Solutions",
        model="Persistent account",
        entry_type=DeviceEntryType.SERVICE,
        configuration_url=BASE_URL,
    )
