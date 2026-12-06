"""The Persistent integration: reminders that nag until done, in Home Assistant.

Signs in with OAuth, keeps the account's reminders and firings current from
Persistent's event stream, and offers actions to create reminders and to complete
or snooze firings. See Persistent's docs/home-assistant-integration.md.
"""

from __future__ import annotations

from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_entry_oauth2_flow, config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import DOMAIN
from .coordinator import PersistentConfigEntry, PersistentCoordinator
from .oauth import async_ensure_implementation
from .services import async_setup_services

PLATFORMS: list[Platform] = [Platform.EVENT, Platform.SENSOR]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the OAuth client and the actions, once for all entries."""
    async_ensure_implementation(hass)
    async_setup_services(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: PersistentConfigEntry) -> bool:
    """Connect one account."""
    async_ensure_implementation(hass)
    implementation = (
        await config_entry_oauth2_flow.async_get_config_entry_implementation(
            hass, entry
        )
    )
    session = config_entry_oauth2_flow.OAuth2Session(hass, entry, implementation)
    coordinator = PersistentCoordinator(hass, entry, session)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    coordinator.async_start_stream()
    return True


async def async_unload_entry(hass: HomeAssistant, entry: PersistentConfigEntry) -> bool:
    """Disconnect one account."""
    await entry.runtime_data.async_stop_stream()
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
