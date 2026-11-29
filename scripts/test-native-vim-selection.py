#!/usr/bin/env python3
"""Fixture Vim selection must survive its isolated child PATH, including wrappers."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("native_fixture", Path(__file__).with_name("test-two-local-webkit.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


class VimSelection(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.launch = self.root / "bin"
        self.launch.mkdir()
        self.env = {"HOME": str(self.root), "PATH": f"{self.launch}:/usr/bin:/bin", "LC_ALL": "C.UTF-8"}

    def executable(self, directory, body):
        directory.mkdir(exist_ok=True)
        path = directory / "vim"
        path.write_text("#!/bin/sh\n" + body + "\n")
        path.chmod(0o700)
        return path

    def version(self, major=9, features="+eval +channel +job +timers"):
        return f"printf '%s\\n' 'VIM - Vi IMproved {major}.2' '{features}'"

    def test_implicit_skips_a_wrapper_that_falls_back_in_private_path(self):
        bad = self.executable(self.root / "shim", self.version(8))
        good = self.executable(self.root / "real", self.version())
        chosen = fixture.select_vim9(self.launch, self.env, caller_path=f"{bad.parent}:{good.parent}")
        self.assertEqual(chosen, good)
        self.assertEqual((self.launch / "vim").resolve(), good)

    def test_explicit_reports_actual_wrapped_version_and_missing_features(self):
        bad = self.executable(self.root / "shim", self.version(8, "+eval -channel +job +timers"))
        with self.assertRaisesRegex(RuntimeError, r"explicit --vim-binary.*VIM - Vi IMproved 8.2.*Missing \+channel"):
            fixture.select_vim9(self.launch, self.env, bad)

    def test_valid_custom_wrapper_uses_fixture_home_path_and_locale(self):
        wrapper = self.executable(self.root / "wrapper",
            '[ "$HOME" = "' + str(self.root) + '" ] && '
            '[ "$PATH" = "' + self.env["PATH"] + '" ] && [ "$LC_ALL" = C.UTF-8 ] || exit 7\n'
            + self.version())
        self.assertEqual(fixture.select_vim9(self.launch, self.env, wrapper), wrapper)


if __name__ == "__main__":
    unittest.main()
