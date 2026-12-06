"""PKCE values must be what Persistent's token endpoint checks (RFC 7636)."""

from __future__ import annotations

import re
import unittest

from tests.harness import load_integration_module

pkce = load_integration_module("pkce")


class PkceTest(unittest.TestCase):
    def test_verifier_uses_only_unreserved_characters_and_a_valid_length(self) -> None:
        verifier = pkce.generate_code_verifier()
        self.assertRegex(verifier, re.compile(r"^[A-Za-z0-9\-._~]{43,128}$"))

    def test_verifiers_are_fresh(self) -> None:
        self.assertNotEqual(
            pkce.generate_code_verifier(), pkce.generate_code_verifier()
        )

    def test_challenge_matches_the_server(self) -> None:
        # The same pair Persistent's own test pins (apps/api/src/lib/oauth/clients.test.ts).
        self.assertEqual(
            pkce.code_challenge("dBjftJeZ4CVP-mB92K9uhvlpxxqJWZMqDAjiQDS82Mg"),
            "0UYfn00pI147pvSVR5t3dr_-r8z04vhu3wkY6mpHTFo",
        )


if __name__ == "__main__":
    unittest.main()
