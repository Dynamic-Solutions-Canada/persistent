"""HTTP client for Persistent's integration API v1 (``/api/integration/v1``).

Every call takes a fresh access token from the OAuth session, so an expired
token is refreshed by Home Assistant before the request rather than failing it.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from aiohttp import ClientError, ClientSession

from .const import API_URL


class PersistentApiError(Exception):
    """Persistent could not be reached, or refused the request."""


class PersistentAuthError(PersistentApiError):
    """Persistent rejected the access token: the connection was revoked."""


class PersistentApiClient:
    """Calls the integration API as one account."""

    def __init__(
        self,
        session: ClientSession,
        access_token: Callable[[], Awaitable[str]],
    ) -> None:
        """``access_token`` returns a currently valid token, refreshing it when needed."""
        self._session = session
        self._access_token = access_token

    async def _request(
        self, method: str, path: str, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        token = await self._access_token()
        try:
            async with self._session.request(
                method,
                f"{API_URL}{path}",
                json=body,
                headers={"Authorization": f"Bearer {token}"},
            ) as response:
                if response.status == 401:
                    raise PersistentAuthError("access token rejected")
                payload = await response.json(content_type=None)
                if response.status >= 400:
                    message = (payload or {}).get("error") or f"HTTP {response.status}"
                    raise PersistentApiError(message)
                return payload or {}
        except ClientError as err:
            raise PersistentApiError(str(err)) from err

    async def async_get_account(self) -> dict[str, Any]:
        """The account's id and display name."""
        return (await self._request("GET", "/account"))["account"]

    async def async_get_reminders(self) -> list[dict[str, Any]]:
        """Every reminder the account can see."""
        return (await self._request("GET", "/reminders"))["reminders"]

    async def async_get_firings(self) -> list[dict[str, Any]]:
        """Firings that need attention now."""
        return (await self._request("GET", "/firings"))["firings"]

    async def async_create_reminder(self, reminder: dict[str, Any]) -> dict[str, Any]:
        """Create a reminder; returns it as stored."""
        return (await self._request("POST", "/reminders", reminder))["reminder"]

    async def async_complete(self, firing_id: str) -> dict[str, Any]:
        """Mark a firing done; returns the firing."""
        return (await self._request("POST", f"/firings/{firing_id}/complete"))["firing"]

    async def async_snooze(self, firing_id: str, minutes: int) -> dict[str, Any]:
        """Snooze a firing for ``minutes``; returns the firing."""
        return (
            await self._request(
                "POST", f"/firings/{firing_id}/snooze", {"minutes": minutes}
            )
        )["firing"]
