#!/usr/bin/env python3
"""Check the normal folder probe's accessibility races without a desktop."""
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch


probe = runpy.run_path(str(Path(__file__).with_name("probe-normal-folder-preview.py")))


class Stale(Exception):
    domain = "atspi_error"
    message = "The application no longer exists"


class PaletteTests(unittest.TestCase):
    def setUp(self):
        self.atspi = Mock()
        self.process = Mock(pid=42)
        self.process.poll.return_value = None
        self.desktop = self.atspi.get_desktop.return_value
        self.desktop.get_child_count.return_value = 1
        repository = SimpleNamespace(GLib=SimpleNamespace(Error=Stale))
        modules = patch.dict(sys.modules, {"gi.repository": repository})
        modules.start()
        self.addCleanup(modules.stop)

    def control(self, name, *children):
        item = Mock()
        item.get_process_id.return_value = self.process.pid
        item.get_name.return_value = name
        item.get_role.return_value = self.atspi.Role.PUSH_BUTTON
        item.get_child_count.return_value = len(children)
        item.get_child_at_index.side_effect = children.__getitem__
        item.get_state_set.return_value.contains.return_value = True
        action = item.get_action_iface.return_value
        action.get_n_actions.return_value = 1
        action.get_action_name.return_value = "press"
        action.do_action.return_value = True
        return item

    def test_reacquire_after_query_and_after_partial_button_scan_without_retyping(self):
        retired = self.control("retired")
        retired.get_name.side_effect = Stale()
        old = self.control("Local file preview")
        unrelated = self.control("Local file preview")
        unrelated.get_process_id.return_value = self.process.pid + 1
        fresh = self.control("Local file preview")
        self.desktop.get_child_at_index.side_effect = [
            self.control("Tools"), retired, self.control("Find a command or session"),
            self.control("app", old, retired), unrelated, self.control("app", fresh),
        ]
        xdo = Mock(return_value=SimpleNamespace(returncode=0, stdout="123"))
        with patch.dict(probe["chooser"], xdo=xdo, focus_is=lambda window: window == "123"):
            probe["focused_palette"](self.atspi, self.process)
        self.assertEqual([c for c in xdo.call_args_list if c.args[0] in ("key", "type")], [
            call("key", "--clearmodifiers", "ctrl+shift+p"),
            call("type", "--clearmodifiers", "--", "Local file preview"),
        ])
        old.get_action_iface.assert_not_called()
        unrelated.get_action_iface.assert_not_called()
        fresh.get_action_iface.return_value.do_action.assert_called_once_with(0)

    def test_replacement_with_duplicate_buttons_fails_closed(self):
        retired = self.control("retired")
        retired.get_name.side_effect = Stale()
        buttons = [self.control("Local file preview") for _ in range(2)]
        self.desktop.get_child_at_index.side_effect = [retired, self.control("app", *buttons)]
        with self.assertRaisesRegex(AssertionError, "Ambiguous"):
            probe["open_control"](self.atspi, self.process, "Local file preview")
        for button in buttons:
            button.get_action_iface.assert_not_called()

    def test_failed_activation_is_not_replayed(self):
        button = self.control("Local file preview")
        self.desktop.get_child_at_index.return_value = button
        action = button.get_action_iface.return_value.do_action
        action.side_effect = [Stale(), True]
        with self.assertRaises(Stale):
            probe["open_control"](self.atspi, self.process, "Local file preview")
        action.assert_called_once_with(0)

    def test_exit_and_other_accessibility_errors_are_not_retried(self):
        item = self.control("retired")
        self.desktop.get_child_at_index.return_value = item
        error = Stale()
        error.message = "IPC disconnected"
        item.get_name.side_effect = error
        with self.assertRaises(Stale):
            probe["open_control"](self.atspi, self.process, "Local file preview")
        item.get_name.side_effect = Stale()
        self.process.poll.side_effect = [None, 1]
        with self.assertRaisesRegex(AssertionError, "exited"):
            probe["open_control"](self.atspi, self.process, "Local file preview")


if __name__ == "__main__":
    unittest.main()
