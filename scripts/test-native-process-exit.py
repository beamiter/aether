#!/usr/bin/env python3
"""Execution completion differs from reaping; never accept a live/stopped PID."""
import os
from pathlib import Path
import runpy
import signal
import tempfile
import time
import unittest

fixture = runpy.run_path(str(Path(__file__).with_name('test-wayland-ime.py')))


class NativeProcessExit(unittest.TestCase):
    def test_aborted_runtime_cannot_pass_the_native_exit_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            log = Path(temporary) / 'webdriver.log'
            log.write_text("thread 'main' (123) panicked at tauri-runtime-wry/src/lib.rs:3643:38:\n"
                           "RefCell already mutably borrowed\n"
                           "thread caused non-unwinding panic. aborting.\n")
            with self.assertRaisesRegex(AssertionError, 'panicked while closing'):
                fixture['require_clean_native_exit'](log)
            log.write_text('wl_surface@30.destroy()\n')
            fixture['require_clean_native_exit'](log)

    def test_live_stopped_then_unreaped_zombie_and_reaped(self):
        read, write = os.pipe()
        child = os.fork()
        if child == 0:
            os.close(write)
            os.read(read, 1)
            os._exit(0)
        os.close(read)
        handle = os.pidfd_open(child)
        def birth():
            return Path(f'/proc/{child}/stat').read_text().rsplit(') ', 1)[1].split()[19]
        stamp = birth()
        try:
            self.assertFalse(fixture['native_process_exited'](handle))
            os.kill(child, signal.SIGSTOP)
            os.waitpid(child, os.WUNTRACED)
            self.assertFalse(fixture['native_process_exited'](handle), 'stopped process accepted as exited')
            os.kill(child, signal.SIGCONT)
            os.write(write, b'x')
            # WNOWAIT proves the exact original PID still exists as a zombie.
            os.waitid(os.P_PID, child, os.WEXITED | os.WNOWAIT)
            self.assertEqual(birth(), stamp)
            deadline = time.monotonic() + 2
            while not fixture['native_process_exited'](handle):
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.01)
            self.assertEqual(os.waitpid(child, 0), (child, 0))
            self.assertTrue(fixture['native_process_exited'](handle))
        finally:
            os.close(handle)
            os.close(write)
            try:
                os.kill(child, signal.SIGKILL)
                os.waitpid(child, 0)
            except ProcessLookupError:
                pass
            except ChildProcessError:
                pass


if __name__ == '__main__':
    unittest.main()
