"""Persistent's OAuth implementation: a public client with PKCE.

Implemented on ``LocalOAuth2Implementation`` rather than Home Assistant's newer
PKCE class so the integration does not depend on a recent release. The verifier
is kept per config flow, keyed by the flow id that Home Assistant carries in the
OAuth ``state``, so two flows started at once cannot mix them up.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlencode

from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_entry_oauth2_flow

from .const import AUTHORIZE_URL, CLIENT_ID, DOMAIN, TOKEN_URL
from .pkce import code_challenge, generate_code_verifier


class PersistentOAuth2Implementation(
    config_entry_oauth2_flow.LocalOAuth2Implementation
):
    """Authorization code with PKCE against Persistent; no client secret."""

    def __init__(self, hass: HomeAssistant) -> None:
        super().__init__(hass, DOMAIN, CLIENT_ID, "", AUTHORIZE_URL, TOKEN_URL)
        self._verifiers: dict[str, str] = {}

    @property
    def name(self) -> str:
        """Shown if Home Assistant ever lists implementations."""
        return "Persistent"

    async def async_generate_authorize_url(self, flow_id: str) -> str:
        """The authorize URL with a fresh S256 challenge for this flow."""
        verifier = generate_code_verifier()
        self._verifiers[flow_id] = verifier
        url = await super().async_generate_authorize_url(flow_id)
        challenge = urlencode(
            {
                "code_challenge": code_challenge(verifier),
                "code_challenge_method": "S256",
            }
        )
        return f"{url}&{challenge}"

    async def async_resolve_external_data(self, external_data: Any) -> dict:
        """Exchange the code, sending this flow's verifier."""
        state = external_data["state"]
        verifier = self._verifiers.pop(state["flow_id"], None)
        if verifier is None:
            raise ValueError("no PKCE verifier for this sign-in; start again")
        return await self._token_request(
            {
                "grant_type": "authorization_code",
                "code": external_data["code"],
                "redirect_uri": state["redirect_uri"],
                "code_verifier": verifier,
            }
        )


def async_ensure_implementation(hass: HomeAssistant) -> None:
    """Register the implementation once; later calls keep the first (and its verifiers)."""
    registered = hass.data.get(config_entry_oauth2_flow.DATA_IMPLEMENTATIONS, {})
    if DOMAIN in registered.get(DOMAIN, {}):
        return
    config_entry_oauth2_flow.async_register_implementation(
        hass, DOMAIN, PersistentOAuth2Implementation(hass)
    )
