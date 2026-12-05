#!/usr/bin/env python3
"""The plan GUI fixture must request a feedback-capable display explicitly."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class DisplayPrerequisite(unittest.TestCase):
    def test_missing_compositor_is_refused_before_creating_a_session(self):
        with tempfile.TemporaryDirectory(prefix='eva-plan-display-args-') as root:
            output = Path(root) / 'proof'
            command = [sys.executable, '-B', str(Path(__file__).with_name('test-eva-plan-draft.py'))]
            for name in ('binary', 'daemon', 'jsh', 'core-source', 'coordinator-source'):
                command.extend(['--' + name, str(Path(root) / 'unavailable')])
            command.extend(['--output', str(output)])
            result = subprocess.run(command, capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode, 2)
            self.assertIn('--wm', result.stderr)
            self.assertFalse(output.exists(), 'display prerequisite must precede profile/process creation')


if __name__ == '__main__':
    unittest.main()
