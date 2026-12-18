"""Deterministic checks for the native compositor's frame stability gate."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch


stable_frame = runpy.run_path(str(Path(__file__).with_name("test-window-opacity-webkit.py")))["stable_frame"]


class Sampling(unittest.TestCase):
    def sample(self, frames, period=0.1):
        count = 0

        class Clock:
            @staticmethod
            def monotonic():
                return count * period

        def capture():
            nonlocal count
            value = frames[min(count, len(frames) - 1)]
            count += 1
            return memoryview(bytes([value]))

        def wait(check, message, timeout):
            while Clock.monotonic() < timeout:
                result = check()
                if result is not None:
                    return result
            raise TimeoutError(message)

        with patch.dict(stable_frame.__globals__, time=Clock, wait=wait):
            frame = stable_frame(capture, lambda image: image, "fixture")
        return frame[0], count

    def test_repeated_old_frames_do_not_win_before_saved_opacity_appears(self):
        value, count = self.sample([90, 90, 90, 100])
        self.assertEqual(value, 100)
        self.assertGreaterEqual(count, 8)

    def test_a_change_restarts_the_interval(self):
        value, count = self.sample([1, 1, 2, 2, 3])
        self.assertEqual(value, 3)
        self.assertGreaterEqual(count, 9)

    def test_slow_capture_still_requires_four_samples(self):
        self.assertEqual(self.sample([100], period=0.5), (100, 4))

    def test_unstable_background_times_out(self):
        with self.assertRaises(TimeoutError):
            self.sample(list(range(60)))


if __name__ == "__main__":
    unittest.main()
