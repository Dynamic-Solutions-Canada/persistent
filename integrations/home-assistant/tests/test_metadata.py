"""Translations, actions and constants agree, so no label or event type goes missing."""

from __future__ import annotations

import json
import re
import unittest

from tests.harness import INTEGRATION_ROOT, ROOT, load_integration_module

const = load_integration_module("const")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


class MetadataTest(unittest.TestCase):
    def setUp(self) -> None:
        self.strings = read_json(INTEGRATION_ROOT / "strings.json")

    def test_english_translation_matches_strings(self) -> None:
        self.assertEqual(
            read_json(INTEGRATION_ROOT / "translations" / "en.json"), self.strings
        )

    def test_every_event_type_has_a_label(self) -> None:
        labels = self.strings["entity"]["event"]["reminders"]["state_attributes"][
            "event_type"
        ]["state"]
        self.assertEqual(set(labels), set(const.EVENT_TYPES))

    def test_every_action_in_services_yaml_is_translated(self) -> None:
        text = (INTEGRATION_ROOT / "services.yaml").read_text(encoding="utf-8")
        actions = set(re.findall(r"^([a-z_]+):$", text, flags=re.MULTILINE))
        self.assertEqual(actions, set(self.strings["services"]))
        self.assertEqual(
            actions,
            {
                const.SERVICE_CREATE_REMINDER,
                const.SERVICE_COMPLETE,
                const.SERVICE_SNOOZE,
            },
        )

    def test_hacs_and_manifest_name_the_same_product(self) -> None:
        manifest = read_json(INTEGRATION_ROOT / "manifest.json")
        hacs = read_json(ROOT / "hacs.json")
        self.assertEqual(manifest["domain"], const.DOMAIN)
        self.assertEqual(manifest["name"], hacs["name"])

    def test_release_notes_exist_for_the_manifest_version(self) -> None:
        version = read_json(INTEGRATION_ROOT / "manifest.json")["version"]
        notes = ROOT / "release-notes" / f"{version}.md"
        self.assertTrue(notes.exists(), f"missing {notes.name}")
        self.assertTrue(
            notes.read_text(encoding="utf-8").startswith("Works with Persistent ")
        )


if __name__ == "__main__":
    unittest.main()
