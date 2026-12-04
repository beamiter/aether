#!/usr/bin/env python3
"""Check restored-tab input evidence without starting a desktop or a shell."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

FIXTURE = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))


class Clock:
    def __init__(self):
        self.now = 0

    def monotonic(self):
        return self.now

    def sleep(self, duration):
        self.now += duration


class Driver:
    def __init__(self, hit=None, *, trusted=True, clipped=False, keyboard_target="4"):
        self.hit = hit
        self.trusted = trusted
        self.clipped = clipped
        self.keyboard_target = keyboard_target
        self.events = []
        self.active = "3"
        self.clicks = 0
        self.enters = 0

    def execute(self, script):
        if script == FIXTURE["READ"]:
            return {"current_tab": self.active, "writable": True, "available_tabs": ["1", "3", "4"],
                    "status": f"Local shell {self.active} active."}
        assert script == "document.body.scrollTop = 0;"

    def click(self, selector, *, trace_hit):
        assert selector == '#local-tab-list [data-epoch="4"]'
        self.clicks += 1
        self.events.append({"type": "click", "trusted": self.trusted, "hit_epoch": self.hit})
        # Model the hosted miss: its click reaches another pane and changes status.
        # A delivered target click whose handler fails leaves its original owner.
        self.active = "1" if self.hit != "4" else "3"

    def type(self, selector, key):
        assert selector == '#local-tab-list [data-epoch="4"]' and key == "\ue007"
        self.enters += 1
        self.events.append({"type": "keydown", "trusted": True, "hit_epoch": self.keyboard_target})
        self.active = "4"

    def evidence(self):
        return {"events": list(self.events), "clipped": self.clipped}


class TabActivationEvidence(unittest.TestCase):
    def activate(self, driver, evidence=None):
        clock = Clock()
        output = io.StringIO()
        with patch.object(FIXTURE["time"], "monotonic", clock.monotonic), \
                patch.object(FIXTURE["time"], "sleep", clock.sleep), contextlib.redirect_stdout(output):
            FIXTURE["_click_tab"](driver, "4", three_pane=True,
                                  pointer_evidence=driver.evidence if evidence is None else evidence)
        return [json.loads(line) for line in output.getvalue().splitlines()]

    def test_misdirected_trusted_pointer_uses_one_targeted_enter(self):
        for hit in [None, "1"]:
            driver = Driver(hit)
            receipt, = self.activate(driver)
            self.assertEqual((driver.clicks, driver.enters, driver.active), (1, 1, "4"))
            self.assertEqual(receipt["case"], "AETHER.THREE_PANES.TAB_KEYBOARD_AFTER_POINTER_MISS")
            self.assertTrue(FIXTURE["tab_pointer_missed"](receipt["pointer"], "4"))
            self.assertTrue(FIXTURE["tab_enter_delivered"](receipt["keyboard"], "4"))

    def test_delivered_target_handler_failure_is_not_recovered(self):
        driver = Driver("4")
        with self.assertRaisesRegex(AssertionError, "Shell 4 did not regain input"):
            self.activate(driver)
        self.assertEqual((driver.clicks, driver.enters), (1, 0))

    def test_absent_clipped_or_untrusted_pointer_evidence_cannot_enable_enter(self):
        for driver, evidence in [(Driver(), lambda: None), (Driver(clipped=True), None),
                                 (Driver(trusted=False), None), (Driver(), lambda: {"events": [], "clipped": False})]:
            with self.assertRaisesRegex(AssertionError, "Shell 4 did not regain input"):
                self.activate(driver, evidence)
            self.assertEqual(driver.enters, 0)

    def test_keyboard_alternate_requires_a_trusted_key_on_the_exact_tab(self):
        driver = Driver(keyboard_target="1")
        with self.assertRaisesRegex(AssertionError, "trusted Enter did not reach the requested tab"):
            self.activate(driver)
        self.assertEqual(driver.enters, 1)

    def test_any_recorded_target_click_prevents_the_alternate(self):
        data = {"events": [{"type": "click", "trusted": True, "hit_epoch": None},
                           {"type": "click", "trusted": False, "hit_epoch": "4"}], "clipped": False}
        self.assertFalse(FIXTURE["tab_pointer_missed"](data, "4"))


if __name__ == "__main__":
    unittest.main()
