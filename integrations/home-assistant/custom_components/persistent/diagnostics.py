"""Diagnostics download: connection state and counts, never tokens or reminder contents."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.core import HomeAssistant

from .coordinator import PersistentConfigEntry

TO_REDACT = {"token", "access_token", "refresh_token"}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: PersistentConfigEntry
) -> dict[str, Any]:
    """What a bug report needs: whether it is connected, and how much it holds."""
    coordinator = entry.runtime_data
    state = coordinator.data
    return {
        "entry": async_redact_data(dict(entry.data), TO_REDACT),
        "last_update_success": coordinator.last_update_success,
        "reminder_count": len(state.reminders) if state else None,
        "active_firing_count": len(state.firings) if state else None,
        "firing_statuses": sorted(
            {firing.get("status") for firing in state.firings.values()}
        )
        if state
        else [],
    }
