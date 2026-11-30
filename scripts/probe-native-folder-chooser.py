#!/usr/bin/env python3
"""Operate only the matching GTK file dialog containing the generated fixture path."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time


DIALOG = r"^(Select Files?|Select Folder|Choose Folder)$"


def xdo(*args, timeout=3):
    return subprocess.run(["xdotool", *args], check=False, timeout=timeout,
                          text=True, stdin=subprocess.DEVNULL, capture_output=True)


def wait(predicate, timeout):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if result := predicate():
            return result
        time.sleep(.08)
    return None


def unique_dialog():
    result = xdo("search", "--onlyvisible", "--name", DIALOG)
    ids = result.stdout.split() if result.returncode == 0 else []
    if len(ids) > 1:
        raise RuntimeError("multiple matching dialogs; no input sent")
    return ids[0] if ids else None


def focus_is(window):
    result = xdo("getwindowfocus")
    return result.returncode == 0 and result.stdout.strip() == window


def send(window, *action):
    if unique_dialog() != window or not focus_is(window):
        raise RuntimeError("the original GTK dialog no longer owns focus")
    if xdo(*action).returncode:
        raise RuntimeError("GTK dialog input failed")


def choose(path):
    if not (os.environ.get("DISPLAY") and os.environ.get("XAUTHORITY")):
        raise RuntimeError("use an authenticated private Xvfb display")
    if path.name != "folder-probe" or not path.parent.name.startswith("aether-folder-probe-"):
        raise ValueError("only use the generated folder-probe directory")
    if not (path / "src" / "probe.tsx").is_file() or not (path / "root.md").is_file():
        raise ValueError("missing generated fixture files")
    window = wait(unique_dialog, 7)
    if window is None:
        return "dialog-not-found"
    if xdo("windowfocus", "--sync", window).returncode:
        return "dialog-focus-failed"
    send(window, "key", "--clearmodifiers", "ctrl+l")
    send(window, "type", "--clearmodifiers", "--", str(path))
    send(window, "key", "--clearmodifiers", "Return")
    if wait(lambda: unique_dialog() != window, 4):
        return "dialog-closed-check-filelist"
    # This observation cannot by itself distinguish navigation from rejection.
    # Dismiss only the exact still-focused dialog; never hunt for or accept files.
    if focus_is(window):
        send(window, "key", "--clearmodifiers", "Escape")
    return "dialog-still-open-after-directory-return"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    outcome = choose(args.fixture.resolve(strict=True))
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NATIVE_FOLDER_DIALOG", "outcome": outcome}), flush=True)
    return 0 if outcome == "dialog-closed-check-filelist" else 1


if __name__ == "__main__":
    raise SystemExit(main())
