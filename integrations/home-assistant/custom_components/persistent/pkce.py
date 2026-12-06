"""PKCE (RFC 7636) helpers for the OAuth flow. Pure functions, so they test without Home Assistant."""

from __future__ import annotations

import base64
import hashlib
import secrets


def generate_code_verifier() -> str:
    """Return a fresh 86-character verifier (64 random bytes, base64url, unpadded)."""
    return secrets.token_urlsafe(64)


def code_challenge(verifier: str) -> str:
    """Return the S256 challenge for a verifier: unpadded base64url of its SHA-256."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
