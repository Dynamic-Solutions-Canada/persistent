"""Config flow: sign in with Persistent through OAuth, and re-authenticate after a revoke.

The account id is the entry's unique id, so the same account cannot be added
twice and re-authentication cannot silently switch accounts.
"""

from __future__ import annotations

from collections.abc import Mapping
import logging
from typing import Any

from homeassistant.config_entries import SOURCE_REAUTH, ConfigFlowResult
from homeassistant.helpers import config_entry_oauth2_flow
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import PersistentApiClient, PersistentApiError
from .const import DOMAIN
from .oauth import async_ensure_implementation

_LOGGER = logging.getLogger(__name__)


class PersistentFlowHandler(
    config_entry_oauth2_flow.AbstractOAuth2FlowHandler, domain=DOMAIN
):
    """Sign in with Persistent."""

    DOMAIN = DOMAIN
    VERSION = 1

    @property
    def logger(self) -> logging.Logger:
        """Logger for the OAuth helper."""
        return _LOGGER

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Start sign-in. Persistent accepts only the My Home Assistant redirect."""
        if "my" not in self.hass.config.components:
            return self.async_abort(reason="my_required")
        async_ensure_implementation(self.hass)
        return await super().async_step_user(user_input)

    async def async_oauth_create_entry(self, data: dict[str, Any]) -> ConfigFlowResult:
        """Name the entry after the account, or update it after re-authentication."""
        token = data["token"]["access_token"]

        async def access_token() -> str:
            return token

        client = PersistentApiClient(async_get_clientsession(self.hass), access_token)
        try:
            account = await client.async_get_account()
        except PersistentApiError:
            return self.async_abort(reason="cannot_connect")

        await self.async_set_unique_id(account["id"])
        if self.source == SOURCE_REAUTH:
            self._abort_if_unique_id_mismatch(reason="wrong_account")
            return self.async_update_reload_and_abort(
                self._get_reauth_entry(), data_updates=data
            )
        self._abort_if_unique_id_configured()
        return self.async_create_entry(
            title=account.get("displayName") or "Persistent", data=data
        )

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> ConfigFlowResult:
        """Persistent stopped accepting the connection, for example after a disconnect."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask before sending the user to sign in again."""
        if user_input is None:
            return self.async_show_form(step_id="reauth_confirm")
        return await self.async_step_user()
