"""Applying stream events to the account state, and the attributes triggers expose."""

from __future__ import annotations

import unittest

from tests.harness import load_integration_module, stream_events

model = load_integration_module("model")


def by_type(kind: str) -> dict:
    return next(event for event in stream_events() if event["type"] == kind)


class ApplyEventTest(unittest.TestCase):
    def test_a_fired_firing_is_active_and_nagging(self) -> None:
        state = model.AccountState()
        self.assertTrue(model.apply_event(state, by_type("reminder.fired")))
        self.assertEqual([f["id"] for f in state.nagging()], ["firing_1"])
        self.assertIn("rem_1", state.reminders)

    def test_a_snoozed_firing_stays_active_but_stops_nagging(self) -> None:
        state = model.AccountState()
        model.apply_event(state, by_type("reminder.fired"))
        model.apply_event(state, by_type("reminder.snoozed"))
        self.assertIn("firing_1", state.firings)
        self.assertEqual(state.nagging(), [])

    def test_a_completed_firing_leaves_the_active_set(self) -> None:
        state = model.AccountState(firings={"firing_2": {"id": "firing_2"}})
        model.apply_event(state, by_type("reminder.completed"))
        self.assertNotIn("firing_2", state.firings)

    def test_deleting_a_reminder_drops_its_firings(self) -> None:
        state = model.AccountState()
        model.apply_event(state, by_type("reminder.fired"))
        model.apply_event(state, by_type("reminder.deleted"))
        self.assertNotIn("rem_1", state.reminders)
        self.assertEqual(state.firings, {})

    def test_hello_and_resync_change_nothing(self) -> None:
        state = model.AccountState()
        self.assertFalse(model.apply_event(state, by_type("hello")))
        self.assertFalse(model.apply_event(state, by_type("resync")))

    def test_from_api_keeps_only_active_firings(self) -> None:
        fired = by_type("reminder.fired")["firing"]
        done = by_type("reminder.completed")["firing"]
        state = model.AccountState.from_api([], [fired, done])
        self.assertEqual(list(state.firings), ["firing_1"])

    def test_firings_for_a_reminder(self) -> None:
        state = model.AccountState()
        model.apply_event(state, by_type("reminder.fired"))
        self.assertEqual(state.firing_ids_for_reminder("rem_1"), ["firing_1"])
        self.assertEqual(state.firing_ids_for_reminder("other"), [])


class EventAttributesTest(unittest.TestCase):
    def test_firing_events_carry_the_contents_and_the_firing(self) -> None:
        attributes = model.event_attributes(by_type("reminder.fired"))
        self.assertEqual(attributes["title"], "Take out the bins")
        self.assertEqual(attributes["notes"], "Blue one too")
        self.assertEqual(attributes["firing_id"], "firing_1")
        self.assertEqual(
            attributes["checklist"],
            [
                {"text": "Garbage", "checked": True},
                {"text": "Recycling", "checked": False},
            ],
        )

    def test_medications_and_sharing_are_exposed(self) -> None:
        attributes = model.event_attributes(by_type("reminder.completed"))
        self.assertEqual(attributes["medications"], ["Ibuprofen 200 mg"])
        self.assertTrue(attributes["shared"])

    def test_a_deletion_carries_only_the_id(self) -> None:
        self.assertEqual(
            model.event_attributes(by_type("reminder.deleted")),
            {"reminder_id": "rem_1"},
        )


if __name__ == "__main__":
    unittest.main()
