"""Constants for the Persistent integration.

The server side of everything here is documented in Persistent's
docs/home-assistant-integration.md; the paths and event names are its v1 contract.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Final

DOMAIN: Final = "persistent"

BASE_URL: Final = "https://persistent.dynamic-solutions.ca"
AUTHORIZE_URL: Final = f"{BASE_URL}/oauth/authorize"
TOKEN_URL: Final = f"{BASE_URL}/api/oauth/token"
API_URL: Final = f"{BASE_URL}/api/integration/v1"
EVENTS_URL: Final = "wss://persistent.dynamic-solutions.ca/api/integration/v1/events"

# Persistent's built-in public OAuth client. It has no secret; PKCE protects the exchange.
CLIENT_ID: Final = "home-assistant"
# The only redirect Persistent accepts. Home Assistant uses it when the My Home
# Assistant integration is loaded (it is part of default_config).
MY_REDIRECT_URI: Final = "https://my.home-assistant.io/redirect/oauth"

# Firing events carry a firing; definition events carry a reminder (or only its id).
FIRING_EVENT_TYPES: Final = (
    "reminder.fired",
    "reminder.refired",
    "reminder.escalated",
    "reminder.completed",
    "reminder.snoozed",
)
DEFINITION_EVENT_TYPES: Final = (
    "reminder.created",
    "reminder.updated",
    "reminder.deleted",
)
# Event entity types drop the "reminder." prefix: "fired", "completed" and so on.
EVENT_TYPES: Final = tuple(
    name.removeprefix("reminder.")
    for name in FIRING_EVENT_TYPES + DEFINITION_EVENT_TYPES
)

# A full refetch as a safety net; live changes arrive over the event stream.
RESYNC_INTERVAL: Final = timedelta(minutes=15)
RECONNECT_MIN_SECONDS: Final = 5
RECONNECT_MAX_SECONDS: Final = 300
# The stream closes with this code when the grant is revoked or the account is deleted.
CLOSE_CODE_REVOKED: Final = 4401

SERVICE_CREATE_REMINDER: Final = "create_reminder"
SERVICE_COMPLETE: Final = "complete"
SERVICE_SNOOZE: Final = "snooze"
