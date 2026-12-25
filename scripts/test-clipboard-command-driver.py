#!/usr/bin/env python3
"""Exercise the clipboard fixture's WebDriver focus race without a desktop."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, call

fixture = runpy.run_path(str(Path(__file__).with_name("test-terminal-clipboard-webkit.py")))
enter = fixture["enter_fixture_command"]
ProtocolError = fixture["F"]["ProtocolError"]
folder = runpy.run_path(str(Path(__file__).with_name("probe-normal-folder-preview.py")))


class WindowReadinessTests(unittest.TestCase):
    def test_duplicate_tools_markers_do_not_authorize_a_control_action(self):
        atspi, process, root = Mock(), Mock(), Mock()
        process.poll.return_value = None
        desktop = atspi.get_desktop.return_value
        desktop.get_child_count.return_value = 1
        desktop.get_child_at_index.return_value = root
        root.get_process_id.return_value = process.pid
        controls = [Mock(), Mock()]
        root.get_child_count.return_value = len(controls)
        root.get_child_at_index.side_effect = controls.__getitem__
        for item in controls:
            item.get_name.return_value = "Tools"
            item.get_role.return_value = atspi.Role.PUSH_BUTTON
            item.get_child_count.return_value = 0
            item.get_state_set.return_value.contains.return_value = True
        self.assertIs(folder["ready_application"](atspi, process, RuntimeError), root)
        with self.assertRaisesRegex(AssertionError, "Ambiguous"):
            folder["by_name"](root, atspi, "Tools", role=atspi.Role.PUSH_BUTTON)
        for item in controls:
            item.get_action_iface.assert_not_called()

    def test_competing_window_has_mapped_before_settings_can_run(self):
        focus, title, driver = Mock(), Mock(), Mock()
        title.side_effect = ["Aether", "OSC52 Other", "OSC52 Other", "Aether", "Aether"]
        driver.execute.side_effect = [False, True]

        def poll(check, message):
            self.assertTrue(any(check() for _ in range(3)), message)

        fixture["settle_competing_window"](focus, title, driver, poll)
        self.assertEqual(focus.call_args_list, [call("OSC52 Other"), call("Aether")])
        self.assertEqual(driver.execute.call_count, 2)
        driver.click.assert_not_called()

    def test_discarded_accessibility_tree_is_reacquired_by_pid(self):
        class Stale(Exception):
            domain = "atspi_error"
            message = "The application no longer exists"

        atspi, process, old, new = Mock(), Mock(), Mock(), Mock()
        process.poll.return_value = None
        desktop = atspi.get_desktop.return_value
        desktop.get_child_count.return_value = 1
        desktop.get_child_at_index.side_effect = [old, new, old, old]
        old.get_process_id.return_value = new.get_process_id.return_value = process.pid
        old.get_name.side_effect = Stale()
        new.get_name.return_value = "Tools"
        new.get_role.return_value = atspi.Role.PUSH_BUTTON
        new.get_child_count.return_value = 0
        ready = folder["ready_application"]
        self.assertIsNone(ready(atspi, process, Stale))
        self.assertIs(ready(atspi, process, Stale), new)
        process.poll.side_effect = [None, 1]
        with self.assertRaisesRegex(AssertionError, "exited"):
            ready(atspi, process, Stale)
        process.poll.side_effect = None
        old.get_name.side_effect = RuntimeError("unrelated")
        with self.assertRaisesRegex(RuntimeError, "unrelated"):
            ready(atspi, process, Stale)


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
