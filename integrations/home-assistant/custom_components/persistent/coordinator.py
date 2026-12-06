"""Keeps one account's reminders and firings current from Persistent's event stream.

The coordinator fetches everything on setup, every ``RESYNC_INTERVAL`` and after
each reconnect, and in between applies stream events as they arrive. Stream
events are also handed to listeners (the event entity) as they come in. Events
sent while the stream is down are not replayed, so a trigger can be missed
during an outage; the state itself catches up on reconnect.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import logging
from typing import Any

from aiohttp import ClientError, WSMsgType, WSServerHandshakeError
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers import config_entry_oauth2_flow
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import PersistentApiClient, PersistentApiError, PersistentAuthError
from .const import (
    CLOSE_CODE_REVOKED,
    DOMAIN,
    EVENTS_URL,
    RECONNECT_MAX_SECONDS,
    RECONNECT_MIN_SECONDS,
    RESYNC_INTERVAL,
)
from .model import AccountState, apply_event

_LOGGER = logging.getLogger(__name__)

type PersistentConfigEntry = ConfigEntry[PersistentCoordinator]


class PersistentCoordinator(DataUpdateCoordinator[AccountState]):
    """One Persistent account: its API client, state and event stream."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        oauth_session: config_entry_oauth2_flow.OAuth2Session,
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=RESYNC_INTERVAL,
        )
        self._oauth_session = oauth_session
        self._http = async_get_clientsession(hass)
        self.client = PersistentApiClient(self._http, self._access_token)
        self.account_id: str = entry.unique_id or ""
        self._event_listeners: list[Callable[[dict[str, Any]], None]] = []
        self._stream_task: asyncio.Task | None = None

    async def _access_token(self) -> str:
        """A valid access token, refreshed by Home Assistant when it has expired."""
        await self._oauth_session.async_ensure_token_valid()
        return self._oauth_session.token["access_token"]

    async def _async_update_data(self) -> AccountState:
        """Fetch every reminder and active firing."""
        try:
            reminders = await self.client.async_get_reminders()
            firings = await self.client.async_get_firings()
        except PersistentAuthError as err:
            raise ConfigEntryAuthFailed("Persistent revoked the connection") from err
        except PersistentApiError as err:
            raise UpdateFailed(str(err)) from err
        return AccountState.from_api(reminders, firings)

    @callback
    def async_add_event_listener(
        self, listener: Callable[[dict[str, Any]], None]
    ) -> CALLBACK_TYPE:
        """Call ``listener`` with each stream event; returns a remover."""
        self._event_listeners.append(listener)
        return lambda: self._event_listeners.remove(listener)

    @callback
    def async_start_stream(self) -> None:
        """Start listening to the event stream in the background."""
        self._stream_task = self.config_entry.async_create_background_task(
            self.hass, self._run_stream(), f"{DOMAIN} event stream"
        )

    async def async_stop_stream(self) -> None:
        """Stop the event stream (on unload)."""
        if self._stream_task is not None:
            self._stream_task.cancel()
            self._stream_task = None

    async def _run_stream(self) -> None:
        """Hold the stream open, reconnecting with backoff, until revoked or unloaded."""
        delay = RECONNECT_MIN_SECONDS
        while True:
            try:
                revoked = await self._listen_once()
                if revoked:
                    self.config_entry.async_start_reauth(self.hass)
                    return
                delay = RECONNECT_MIN_SECONDS
            except ConfigEntryAuthFailed:
                # The refresh token was refused; Home Assistant starts re-authentication.
                return
            except WSServerHandshakeError as err:
                if err.status == 401:
                    # The token was revoked before it expired.
                    self.config_entry.async_start_reauth(self.hass)
                    return
                _LOGGER.debug("event stream refused: %s", err)
            except (ClientError, PersistentApiError, TimeoutError) as err:
                _LOGGER.debug("event stream disconnected: %s", err)
            await asyncio.sleep(delay)
            delay = min(delay * 2, RECONNECT_MAX_SECONDS)

    async def _listen_once(self) -> bool:
        """Read one connection until it closes. Returns whether access was revoked."""
        token = await self._access_token()
        async with self._http.ws_connect(
            EVENTS_URL,
            headers={"Authorization": f"Bearer {token}"},
            heartbeat=55,
        ) as socket:
            async for message in socket:
                if message.type != WSMsgType.TEXT:
                    break
                await self._handle_event(message.json())
            return socket.close_code == CLOSE_CODE_REVOKED

    async def _handle_event(self, event: dict[str, Any]) -> None:
        """Apply one stream event and pass it to listeners."""
        kind = event.get("type")
        if kind in ("hello", "resync"):
            # Anything missed while disconnected, or a change too broad to apply.
            await self.async_request_refresh()
            return
        if self.data is not None and apply_event(self.data, event):
            self.async_set_updated_data(self.data)
        for listener in list(self._event_listeners):
            listener(event)
