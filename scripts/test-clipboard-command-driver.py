#!/usr/bin/env python3
"""Exercise the clipboard fixture's WebDriver focus race without a desktop."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

fixture = runpy.run_path(str(Path(__file__).with_name("test-terminal-clipboard-webkit.py")))
enter = fixture["enter_fixture_command"]
ProtocolError = fixture["F"]["ProtocolError"]


class CommandEntryTests(unittest.TestCase):
    def setUp(self):
        self.driver = Mock()
        self.current = {"current_tab": "first", "draft": "", "writable": True}
        self.command = "printf '中文'"

    def run_command(self, on_type):
        self.driver.type.side_effect = on_type
        enter(self.driver, self.current.copy, self.command)

    def test_layout_change_before_input_reopens_control_and_sends_once(self):
        def type_command(selector, text):
            if self.driver.type.call_count == 1:
                raise ProtocolError("input", "element not interactable")
            self.current["draft"] = text

        self.driver.execute.side_effect = [False, True]
        self.run_command(type_command)
        self.assertEqual(self.driver.type.call_count, 2)
        self.assertEqual([c.args for c in self.driver.click.call_args_list],
                         [("#input",), ("#send",)])

    def test_failed_input_never_appends_to_a_draft_or_switches_owners(self):
        for update in [{"draft": "printf"}, {"current_tab": "second"}]:
            with self.subTest(update=update):
                self.current.update(current_tab="first", draft="")
                self.driver.reset_mock()

                def interrupted(selector, text):
                    self.current.update(update)
                    raise ProtocolError("input", "element not interactable")

                with self.assertRaises(AssertionError):
                    self.run_command(interrupted)
                self.driver.type.assert_called_once()
                self.driver.click.assert_not_called()

    def test_unrelated_driver_errors_propagate(self):
        with self.assertRaises(ProtocolError):
            self.run_command(ProtocolError("input", "stale element reference"))
        self.driver.type.assert_called_once()
        self.driver.click.assert_not_called()

    def test_send_failure_is_not_replayed(self):
        self.driver.click.side_effect = ProtocolError("send", "element not interactable")
        with self.assertRaises(ProtocolError):
            self.run_command(lambda selector, text: self.current.update(draft=text))
        self.driver.type.assert_called_once()
        self.driver.click.assert_called_once_with("#send")


if __name__ == "__main__":
    unittest.main()
