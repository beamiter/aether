#!/usr/bin/env python3
"""Check WebKit input evidence without starting a desktop or a shell."""
import codecs
import contextlib
import io
import itertools
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, call, patch

FIXTURE = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
WORKBENCH = runpy.run_path(str(Path(__file__).with_name("test-workbench-webkit.py")))


class Clock:
    def __init__(self):
        self.now = 0

    def monotonic(self):
        return self.now

    def sleep(self, duration):
        self.now += duration


class Driver:
    LOCAL = '#local-tab-list [data-epoch="4"]'
    WORKSPACE = '#workspace-group-tab-list button[data-kind="local"][data-pane-key="4"]'

    def __init__(self, hit=None, *, trusted=True, clipped=False, keyboard_target="4", single_local=False):
        self.hit = hit
        self.single_local = single_local
        self.trusted = trusted
        self.clipped = clipped
        self.keyboard_target = keyboard_target
        self.events = []
        self.active = None if single_local else "3"
        self.clicks = 0
        self.enters = 0

    def execute(self, script, args=()):
        if args:
            assert args == [self.WORKSPACE]
            assert "querySelectorAll('#local-tab-list [data-epoch]').length === 1" in script
            assert "querySelectorAll(arguments[0]).length === 1" in script
            return self.single_local
        if script == FIXTURE["READ"]:
            return {"current_tab": self.active, "writable": True,
                    "available_tabs": ["4"] if self.single_local else ["1", "3", "4"],
                    "status": f"Local shell {self.active} active."}
        assert script == "document.body.scrollTop = 0;"

    def click(self, selector, *, trace_hit):
        assert selector == (self.WORKSPACE if self.single_local else self.LOCAL)
        self.clicks += 1
        self.events.append({"type": "click", "trusted": self.trusted, "hit_epoch": self.hit})
        if self.single_local:
            self.active = self.hit
            return
        # Model the hosted miss: its click reaches another pane and changes status.
        # A delivered target click whose handler fails leaves its original owner.
        self.active = "1" if self.hit != "4" else "3"

    def type(self, selector, key):
        assert selector == self.LOCAL and key == "\ue007"
        self.enters += 1
        self.events.append({"type": "keydown", "trusted": True, "hit_epoch": self.keyboard_target})
        self.active = "4"

    def evidence(self):
        return {"events": list(self.events), "clipped": self.clipped}


class HyperlinkEvidence(unittest.TestCase):
    def test_waits_for_exact_output_cell_and_delivered_move_before_ctrl(self):
        driver = Mock()
        marker = "VALID_LINK"
        driver.execute.side_effect = itertools.chain([
            {"transport": "channel"}, {"row": 2, "col": 10},
            {"dump": f"$ printf '{marker}'"},             # command echo
            {"dump": "\n          VALID_LINK\n"},         # previous row
            {"dump": "\n\n         VALID_LINK"},          # previous column
            {"dump": "\n\n          VALID_LINK$ "},       # prompt after output
            {"x": 45, "y": 70}, None, False, True, None,   # move arrives on the second poll
        ], itertools.repeat(["", "", False]))
        clock = Clock()
        with patch.object(FIXTURE["time"], "monotonic", clock.monotonic), \
                patch.object(FIXTURE["time"], "sleep", clock.sleep):
            # A real Ctrl gesture must still fail when the hint never appears.
            with self.assertRaisesRegex(AssertionError, "Ctrl-hover did not match"):
                FIXTURE["exercise_hyperlinks"](driver, Path("."))
        command = driver.type.call_args.args[1]
        self.assertNotIn(marker, command)
        self.assertIn("\x07VALID_LINK\x1b", codecs.decode(command, "unicode_escape"))
        self.assertEqual(driver.click.call_args_list.count(call("#copy-visible")), 4)
        moves = [c for c in driver.execute.call_args_list if "return window.__aetherLinkMove.hit" in c.args[0]]
        self.assertEqual(len(moves), 2)
        sent = [c.args[2]["actions"][0] for c in driver.command.call_args_list if c.args[:2] == ("POST", "/actions")]
        self.assertEqual([item["type"] for item in sent], ["pointer", "key"])
        self.assertEqual(sent[1]["actions"], [{"type": "keyDown", "value": "\ue009"}])


class TabCloseEvidence(unittest.TestCase):
    before = {"tabs": [["g1", "3", False], ["g2", "4", True]], "ready": True, "review": False, "status": ""}
    refused = dict(before, status=WORKBENCH["STALE_CLOSE"])
    close = call("#terminal-close-tab")

    def setUp(self):
        self.driver = Mock()
        self.driver.execute.return_value = True

    def attempt(self, *states, births=("original",) * 3):
        close_tab = WORKBENCH["close_added_tab"]
        read = Mock(side_effect=itertools.chain(states, itertools.repeat(states[-1])))
        clock = Clock()
        with patch.dict(close_tab.__globals__, tab_close_state=read, shell_at_prompt=lambda owner: owner == (4, "added")), \
                patch.dict(WORKBENCH["NATIVE"], birth=Mock(side_effect=[*births, None])), \
                patch.object(FIXTURE["time"], "monotonic", clock.monotonic), \
                patch.object(FIXTURE["time"], "sleep", clock.sleep), contextlib.redirect_stdout(io.StringIO()):
            close_tab(self.driver, (4, "added"), (3, "original"))

    def test_fresh_refusal_allows_one_new_request_for_same_shell(self):
        for status in (WORKBENCH["STALE_CLOSE"], WORKBENCH["WORK_CHANGED_CLOSE"], WORKBENCH["TIMED_OUT_CLOSE"]):
            with self.subTest(status=status):
                self.driver.reset_mock()
                refused = dict(self.before, status=status)
                self.attempt(self.before, refused, refused, {"tabs": [["g1", "3", True]]})
                self.assertEqual(self.driver.click.call_args_list, [self.close, self.close])

    def test_last_pane_inspection_refusal_must_be_fresh_exact_and_for_the_same_shell(self):
        message = "Closed 0 of 1 pane. 1 still open. Terminal work changed during close. Review this pane again."
        refused = dict(self.before, status=message)
        self.attempt(self.before, refused, refused, dict(self.before, tabs=[["g1", "3", True]]))
        self.assertEqual(self.driver.click.call_args_list, [self.close, self.close])
        for states in [
            (refused, refused),
            (self.before, refused, dict(refused, tabs=[["g1", "3", False], ["g2", "5", True]])),
            (self.before, dict(refused, status=message.replace("0 of 1 pane. 1", "0 of 2 panes. 2"))),
            (self.before, dict(refused, status=message.replace("0 of 1 pane", "1 of 2 panes"))),
            (self.before, dict(refused, status=message.replace("still open", "closure unconfirmed"))),
            (self.before, dict(refused, status=message + " Another failure.")),
        ]:
            with self.subTest(states=states):
                self.driver.reset_mock()
                with self.assertRaises(AssertionError):
                    self.attempt(*states)
                self.assertEqual(self.driver.click.call_args_list, [self.close])

    def test_old_commit_refusal_or_partial_result_never_repeats_close(self):
        refused = dict(self.before, status=WORKBENCH["WORK_CHANGED_CLOSE"])
        partial = dict(self.before, status="Closed 0 workspace tabs. 1 panes could not close. " + refused["status"])
        timeout = dict(self.before, status=WORKBENCH["TIMED_OUT_CLOSE"])
        incomplete = dict(self.before, status="Closed 1 of 2 panes. 1 still open. Terminal process inspection timed out. Prepare again.")
        for initial, result in [(refused, refused), (self.before, partial), (timeout, timeout), (self.before, incomplete)]:
            with self.subTest(status=result["status"]):
                self.driver.reset_mock()
                with self.assertRaisesRegex(AssertionError, "tab close did not finish"):
                    self.attempt(initial, result)
                self.assertEqual(self.driver.click.call_args_list, [self.close])

    def test_second_request_cannot_retry_or_confirm_a_new_review(self):
        self.driver.execute.return_value = False
        for refused in (self.refused, dict(self.before, status=WORKBENCH["PANE_CHANGED_CLOSE"])):
            with self.subTest(status=refused["status"]):
                self.driver.reset_mock()
                with self.assertRaisesRegex(AssertionError, "original plain shell did not resume"):
                    self.attempt(self.before, refused, refused, dict(refused, review=True))
                self.assertEqual(self.driver.click.call_args_list, [self.close, self.close])

    def test_stale_refusal_or_changed_target_never_repeats_close(self):
        changed = dict(self.refused, tabs=[["g1", "3", False], ["g2", "5", True]])
        for name, initial, recheck, birth in [
            ("old status", self.refused, self.refused, "original"),
            ("new pane", self.before, changed, "original"),
            ("reused PID", self.before, self.refused, "replacement"),
        ]:
            with self.subTest(name):
                self.driver.reset_mock()
                with self.assertRaises(AssertionError):
                    self.attempt(initial, self.refused, recheck, births=("original", birth, "original"))
                self.assertEqual(self.driver.click.call_args_list, [self.close])


class RecoveredThreePaneEvidence(unittest.TestCase):
    activation = {"enter": 1, "click": 1, "untrusted": 0}
    settled = {"triple": True, "pressed": True, "refused": False, "unchanged": True, "ready": True}

    def activate(self, *states, receipt=None):
        driver = Mock()
        # Menu revealed but still disabled, ready, listeners installed,
        # gesture receipt, then observer acknowledgements.
        driver.execute.side_effect = itertools.chain(
            [False, True, None, self.activation if receipt is None else receipt],
            states, itertools.repeat(states[-1]))
        clock = Clock()
        with patch.object(FIXTURE["time"], "monotonic", clock.monotonic), \
                patch.object(FIXTURE["time"], "sleep", clock.sleep):
            try:
                FIXTURE["activate_recovered_three_panes"](driver)
            finally:
                driver.type.assert_called_once_with("#split-three-local", "\ue007")
                driver.click.assert_not_called()
        return driver

    def test_late_control_and_observers_do_not_repeat_the_toggle(self):
        driver = self.activate(dict(self.settled, ready=False), self.settled)
        self.assertEqual(driver.execute.call_count, 6)

    def test_save_ready_cannot_stand_in_for_trusted_target_activation(self):
        for change in [dict(enter=0), dict(click=0), dict(click=2), dict(untrusted=1)]:
            with self.subTest(change=change), self.assertRaisesRegex(AssertionError, "trusted Enter and click"):
                self.activate(self.settled, receipt={**self.activation, **change})

    def test_handler_failure_and_missing_observers_are_not_retried(self):
        for change, reason in [(dict(triple=False), "retain three panes"), (dict(pressed=False), "retain three panes"),
                               (dict(refused=True), "refused"), (dict(unchanged=False), "before explicit save"),
                               (dict(ready=False), "observer readiness")]:
            with self.subTest(change=change), self.assertRaisesRegex(AssertionError, reason):
                self.activate({**self.settled, **change})


class TabActivationEvidence(unittest.TestCase):
    def test_single_local_tab_uses_the_visible_workspace_button(self):
        driver = Driver("4", single_local=True)
        FIXTURE["_click_tab"](driver, "4", three_pane=False)
        self.assertEqual((driver.clicks, driver.enters, driver.active), (1, 0, "4"))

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
