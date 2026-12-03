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


def choose(path, *, cancel_only=False, observe_unclosed=None):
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
    if cancel_only:
        send(window, "key", "--clearmodifiers", "Escape")
        return ("control-dialog-cancelled" if wait(lambda: unique_dialog() != window, 4)
                else "control-dialog-still-open")
    # Visit the owned fixture parent, then select the real folder row.
    send(window, "key", "--clearmodifiers", "alt+Home")
    # Select the visible fixture row and activate only the unique owned,
    # visible and enabled native Select button.
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    owner = xdo("getwindowpid", window)
    if owner.returncode == 0:
        pid = int(owner.stdout.strip())
        def folder_row():
            desktop = Atspi.get_desktop(0)
            pending = [item for i in range(desktop.get_child_count())
                       if (item := desktop.get_child_at_index(i)) is not None and item.get_process_id() == pid]
            matches = []
            while pending:
                item = pending.pop()
                item.clear_cache()
                states = item.get_state_set()
                if item.get_name() == path.name and item.get_role() == Atspi.Role.TABLE_CELL and all(
                    states.contains(state) for state in (Atspi.StateType.SHOWING, Atspi.StateType.VISIBLE, Atspi.StateType.SELECTABLE)):
                    matches.append(item)
                pending.extend(child for i in range(item.get_child_count())
                               if (child := item.get_child_at_index(i)) is not None)
            if len(matches) > 1:
                raise RuntimeError("ambiguous owned folder row")
            return matches[0] if matches else None
        row = wait(folder_row, 5)
        if row is None:
            raise RuntimeError("owned fixture folder row not visible")
        component = row.get_component_iface()
        assert component is not None, "native folder row has no geometry"
        box = component.get_extents(Atspi.CoordType.SCREEN)
        screen = xdo("getdisplaygeometry")
        assert screen.returncode == 0
        width, height = map(int, screen.stdout.split())
        x, y = box.x + box.width // 2, box.y + box.height // 2
        assert box.width > 0 and box.height > 0 and 0 <= x < width and 0 <= y < height, "native folder row is offscreen"
        send(window, "mousemove", "--sync", str(x), str(y), "click", "1")
        def selected():
            row.clear_cache()
            return row.get_state_set().contains(Atspi.StateType.SELECTED)
        assert wait(selected, 3), "native folder row did not become selected"
        def select_button():
            desktop = Atspi.get_desktop(0)
            roots = [item for i in range(desktop.get_child_count())
                     if (item := desktop.get_child_at_index(i)) is not None and item.get_process_id() == pid]
            if len(roots) != 1:
                return None
            roots[0].clear_cache()
            pending = [roots[0]]
            matches = []
            while pending:
                item = pending.pop()
                states = item.get_state_set()
                if item.get_name() == "Select" and item.get_role() == Atspi.Role.PUSH_BUTTON and all(
                    states.contains(state) for state in (Atspi.StateType.SHOWING, Atspi.StateType.VISIBLE,
                                                         Atspi.StateType.ENABLED, Atspi.StateType.SENSITIVE)):
                    matches.append(item)
                pending.extend(child for i in range(item.get_child_count())
                               if (child := item.get_child_at_index(i)) is not None)
            if len(matches) > 1:
                raise RuntimeError("ambiguous native Select control; no input sent")
            return matches[0] if matches else None
        button = wait(select_button, 3)
        if button is not None:
            if unique_dialog() != window or not focus_is(window):
                raise RuntimeError("the original GTK dialog no longer owns focus")
            action = button.get_action_iface()
            indexes = [i for i in range(action.get_n_actions())
                       if action.get_action_name(i) in {"activate", "click", "press"}]
            if len(indexes) != 1 or not action.do_action(indexes[0]):
                raise RuntimeError("owned native Select action failed")
            if wait(lambda: unique_dialog() != window, 4):
                return "dialog-closed-check-filelist"
    # This observation cannot by itself distinguish navigation from rejection.
    # Dismiss only the exact still-focused dialog; never hunt for or accept files.
    try:
        if observe_unclosed is not None and unique_dialog() == window:
            result = xdo("getwindowname", window)
            title = result.stdout.strip() if result.returncode == 0 else ""
            if title in {"Select File", "Select Files", "Select Folder", "Choose Folder"}:
                observe_unclosed(title)
    finally:
        if unique_dialog() == window and focus_is(window):
            send(window, "key", "--clearmodifiers", "Escape")
    return "dialog-still-open-after-directory-return"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--cancel-only", action="store_true")
    args = parser.parse_args()
    outcome = choose(args.fixture.resolve(strict=True), cancel_only=args.cancel_only)
    variant = "SINGLE_FILE_CONTROL_DIALOG" if args.cancel_only else "NATIVE_FOLDER_DIALOG"
    print(json.dumps({"case": f"AETHER.LOCAL_PREVIEW.{variant}", "outcome": outcome}), flush=True)
    success = "control-dialog-cancelled" if args.cancel_only else "dialog-closed-check-filelist"
    return 0 if outcome == success else 1


if __name__ == "__main__":
    raise SystemExit(main())
