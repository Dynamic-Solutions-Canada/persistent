"""Actions: create a reminder, and complete or snooze a firing.

Each action acts on one Persistent account: the ``config_entry_id`` given, or the
only one when just one is set up. Complete and snooze take a ``firing_id`` (from a
trigger's attributes) or a ``reminder_id``, which acts on all of that reminder's
firings that need attention.
"""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .api import PersistentApiError
from .const import DOMAIN, SERVICE_COMPLETE, SERVICE_CREATE_REMINDER, SERVICE_SNOOZE
from .coordinator import PersistentCoordinator

ATTR_ENTRY = "config_entry_id"
MAX_MINUTES = 525_600

_ENTRY_FIELD = {vol.Optional(ATTR_ENTRY): cv.string}
_TARGET_FIELDS = {
    vol.Exclusive("firing_id", "target"): cv.string,
    vol.Exclusive("reminder_id", "target"): cv.string,
}

CREATE_SCHEMA = vol.Schema(
    {
        **_ENTRY_FIELD,
        vol.Required("title"): vol.All(cv.string, vol.Length(min=1, max=200)),
        vol.Optional("notes"): vol.All(cv.string, vol.Length(max=2000)),
        vol.Optional("checklist"): vol.All(cv.ensure_list, [cv.string]),
        vol.Exclusive("at", "when"): cv.datetime,
        vol.Exclusive("in_minutes", "when"): vol.All(
            vol.Coerce(int), vol.Range(min=0, max=MAX_MINUTES)
        ),
        vol.Optional("alarm", default=False): cv.boolean,
    }
)
COMPLETE_SCHEMA = vol.Schema({**_ENTRY_FIELD, **_TARGET_FIELDS})
SNOOZE_SCHEMA = vol.Schema(
    {
        **_ENTRY_FIELD,
        **_TARGET_FIELDS,
        vol.Required("minutes"): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=MAX_MINUTES)
        ),
    }
)


def _coordinator(hass: HomeAssistant, call: ServiceCall) -> PersistentCoordinator:
    """The loaded account the call names, or the only one."""
    entries = [
        entry
        for entry in hass.config_entries.async_entries(DOMAIN)
        if entry.state is ConfigEntryState.LOADED
    ]
    wanted = call.data.get(ATTR_ENTRY)
    if wanted:
        entries = [entry for entry in entries if entry.entry_id == wanted]
    if len(entries) != 1:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="no_account" if not entries else "choose_account",
        )
    return entries[0].runtime_data


def _firing_ids(coordinator: PersistentCoordinator, call: ServiceCall) -> list[str]:
    """The firings a complete or snooze call targets."""
    if firing_id := call.data.get("firing_id"):
        return [firing_id]
    reminder_id = call.data.get("reminder_id")
    if not reminder_id:
        raise ServiceValidationError(
            translation_domain=DOMAIN, translation_key="no_target"
        )
    ids = coordinator.data.firing_ids_for_reminder(reminder_id)
    if not ids:
        raise ServiceValidationError(
            translation_domain=DOMAIN, translation_key="nothing_to_act_on"
        )
    return ids


def _create_body(data: dict[str, Any]) -> dict[str, Any]:
    """The integration API's create body from the action's fields."""
    body: dict[str, Any] = {"title": data["title"], "alarm": data["alarm"]}
    if data.get("notes"):
        body["notes"] = data["notes"]
    if checklist := [item for item in data.get("checklist", []) if item.strip()]:
        body["checklist"] = checklist
    if (at := data.get("at")) is not None:
        # A naive time from the UI is Home Assistant's local time.
        if at.tzinfo is None:
            at = at.replace(tzinfo=dt_util.get_default_time_zone())
        body["at"] = at.isoformat()
    elif (minutes := data.get("in_minutes")) is not None:
        body["inMinutes"] = minutes
    return body


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Register the actions once, for every account."""

    async def create_reminder(call: ServiceCall) -> ServiceResponse:
        coordinator = _coordinator(hass, call)
        try:
            reminder = await coordinator.client.async_create_reminder(
                _create_body(call.data)
            )
        except PersistentApiError as err:
            raise HomeAssistantError(str(err)) from err
        return {"reminder": reminder}

    async def complete(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call)
        try:
            for firing_id in _firing_ids(coordinator, call):
                await coordinator.client.async_complete(firing_id)
        except PersistentApiError as err:
            raise HomeAssistantError(str(err)) from err

    async def snooze(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call)
        try:
            for firing_id in _firing_ids(coordinator, call):
                await coordinator.client.async_snooze(firing_id, call.data["minutes"])
        except PersistentApiError as err:
            raise HomeAssistantError(str(err)) from err

    hass.services.async_register(
        DOMAIN,
        SERVICE_CREATE_REMINDER,
        create_reminder,
        schema=CREATE_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN, SERVICE_COMPLETE, complete, schema=COMPLETE_SCHEMA
    )
    hass.services.async_register(DOMAIN, SERVICE_SNOOZE, snooze, schema=SNOOZE_SCHEMA)
