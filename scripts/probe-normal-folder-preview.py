#!/usr/bin/env python3
"""Observe chooser dialogs in a normally launched Aether on an isolated X11 display."""
import argparse
from collections import deque
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile

native = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
chooser = runpy.run_path(str(Path(__file__).with_name("probe-native-folder-chooser.py")))


CONTROL = "Aether isolated GTK control"


def nodes(root):
    queue = deque([root])
    for _ in range(1024):
        if not queue:
            return
        item = queue.popleft()
        yield item
        for index in range(min(item.get_child_count(), 256)):
            child = item.get_child_at_index(index)
            if child is not None:
                queue.append(child)


def matching_controls(root, atspi, name, *, role=None, focusable=False):
    return (
        item for item in nodes(root)
        if item.get_name() == name and (role is None or item.get_role() == role)
        and item.get_state_set().contains(atspi.StateType.SHOWING)
        and item.get_state_set().contains(atspi.StateType.VISIBLE)
        and (not focusable or item.get_state_set().contains(atspi.StateType.FOCUSABLE))
    )


def by_name(root, atspi, name, *, role=None, focusable=False):
    matches = list(matching_controls(root, atspi, name, role=role, focusable=focusable))
    if len(matches) > 1:
        raise AssertionError("Ambiguous accessible control; no input sent")
    return matches[0] if matches else None


def activate(item):
    action = item.get_action_iface()
    count = action.get_n_actions() if action is not None else 0
    if not 0 <= count <= 16:
        raise AssertionError("Unexpected accessible action count")
    indexes = [i for i in range(count)
               if (action.get_action_name(i) or "").casefold() in {"activate", "click", "press"}]
    return len(indexes) == 1 and action.do_action(indexes[0])


def open_control(atspi, process, name, *, mouse=False, role=None):
    def find(root):
        return by_name(root, atspi, name, role=role, focusable=mouse)

    try:
        item = native["wait_for"](lambda: observe_application(atspi, process, find),
                                  "Named accessible control not available: " + name)
    except AssertionError:
        def report_picker(root):
            labels = ("Local file preview", "Select one file", "Select a local folder",
                      "Clear local access", "No local files authorized.")
            exposed = {label: {"named": 0, "visible": 0, "focusable_visible": 0} for label in labels}
            for candidate in nodes(root):
                counts = exposed.get(candidate.get_name())
                if counts is None:
                    continue
                counts["named"] += 1
                states = candidate.get_state_set()
                if states.contains(atspi.StateType.SHOWING) and states.contains(atspi.StateType.VISIBLE):
                    counts["visible"] += 1
                    if states.contains(atspi.StateType.FOCUSABLE):
                        counts["focusable_visible"] += 1
            print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_PICKER_ACCESSIBILITY",
                              "label_counts": exposed}), flush=True)
        if mouse:
            observe_application(atspi, process, report_picker)
        raise
    if not mouse:
        assert activate(item), "Named accessible activation failed: " + name
        return
    component = item.get_component_iface()
    assert component is not None, "Missing file input geometry"
    box = component.get_extents(atspi.CoordType.SCREEN)
    assert 0 < box.width <= 500 and 0 < box.height <= 120, "Unexpected file input geometry"
    x, y = box.x + box.width // 2, box.y + box.height // 2
    screen = chooser["xdo"]("getdisplaygeometry")
    assert screen.returncode == 0, "Could not inspect private X11 geometry"
    width, height = map(int, screen.stdout.split())
    assert 0 <= x < width and 0 <= y < height, "File input is offscreen"
    assert chooser["xdo"]("mousemove", "--sync", str(x), str(y), "click", "1").returncode == 0


def preview_controls(atspi, root):
    checks = (("Preview file", atspi.Role.COMBO_BOX),
              ("Preview selected file", atspi.Role.PUSH_BUTTON))
    result = {}
    for label, role in checks:
        node = by_name(root, atspi, label, role=role)
        if node is None:
            result[label] = "missing"
            continue
        states = node.get_state_set()
        enabled = states.contains(atspi.StateType.ENABLED)
        sensitive = states.contains(atspi.StateType.SENSITIVE)
        result[label] = ("enabled" if enabled else "disabled") if enabled == sensitive else "mixed"
    return result


def require_preview_controls(atspi, process, expected, stage):
    observed = None

    def matches():
        nonlocal observed
        observed = observe_application(atspi, process, lambda root: preview_controls(atspi, root))
        return observed is not None and all(state == expected for state in observed.values())

    try:
        native["wait_for"](matches, "Preview controls do not have the expected access state")
    finally:
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_PERMISSION_STATE",
                          "stage": stage, "controls": observed}), flush=True)


def has_two_file_notice(atspi, root):
    # WebKit may expose a live region's text as an accessible Text
    # interface instead of using it as the node's accessible name.
    expected = "2 local preview files available. Contents are a selected snapshot, not live disk or remote session data."
    for item in nodes(root):
        states = item.get_state_set()
        if not (states.contains(atspi.StateType.SHOWING) and states.contains(atspi.StateType.VISIBLE)):
            continue
        if item.get_name() == expected:
            return True
        if item.get_role() != atspi.Role.STATUS_BAR:
            continue
        value = item.get_text_iface()
        if value is not None and value.get_character_count() == len(expected):
            if atspi.Text.get_text(value, 0, len(expected)) == expected:
                return True
    return False


def report_unclosed_folder_dialog(atspi, root, title):
    # Only inspect the already isolated Aether app and known GTK title on
    # failure. Do not print arbitrary native UI text, paths or dialog contents.
    roles = (atspi.Role.DIALOG, atspi.Role.FILE_CHOOSER, atspi.Role.FRAME)
    dialogs = [child for item in range(min(root.get_child_count(), 32))
               if (child := root.get_child_at_index(item)) is not None
               and child.get_role() in roles and child.get_name() == title]
    fixture = {"root.md": False, "src": False}
    labels = {"Open": False, "Select": False, "Cancel": False}
    if len(dialogs) == 1:
        for item in nodes(dialogs[0]):
            states = item.get_state_set()
            if not (states.contains(atspi.StateType.VISIBLE) and states.contains(atspi.StateType.SHOWING)):
                continue
            name = item.get_name()
            if name in fixture:
                fixture[name] = True
            if name in labels and item.get_role() == atspi.Role.PUSH_BUTTON:
                labels[name] = True
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_FOLDER_DIALOG_UNCLOSED",
                      "title": title, "matching_dialogs": len(dialogs),
                      "fixture_visible": fixture, "actions_visible": labels}), flush=True)


def observe_application(atspi, process, read, error_type=None):
    # WebKit can replace a subtree even after the toolbar is ready. Discard
    # the entire partial scan: a later sibling could make a match ambiguous.
    # Only reads belong here. Never replay an activation, key or mouse event.
    if error_type is None:
        from gi.repository import GLib
        error_type = GLib.Error
    try:
        root = app_by_pid(atspi, process)
        if root is not None:
            root.clear_cache()
            return read(root)
    except error_type as error:
        if error.domain != "atspi_error" or "application no longer exists" not in error.message.lower():
            raise
        assert process.poll() is None, "Application exited during accessibility inspection"
    return None


def ready_application(atspi, process, error_type):
    def ready(root):
        # The toolbar and Workspace summary can both expose Tools. This is
        # only a readiness marker, never the target of an action.
        tools = matching_controls(root, atspi, "Tools", role=atspi.Role.PUSH_BUTTON)
        return root if next(tools, None) is not None else None

    return observe_application(atspi, process, ready, error_type)


def focused_palette(atspi, process):
    from gi.repository import GLib
    pid = process.pid
    # The preview is under Workspace tools, not Session controls.
    # Use its public command to scroll the exact panel into view.
    def window_for_process():
        result = chooser["xdo"]("search", "--onlyvisible", "--all", "--pid", str(pid),
                                "--name", "^Aether$")
        ids = result.stdout.split() if result.returncode == 0 else []
        assert len(ids) <= 1, "Ambiguous Aether window; no input sent"
        return ids[0] if ids else None

    window = native["wait_for"](window_for_process, "Aether X11 window unavailable")
    assert chooser["xdo"]("windowfocus", "--sync", window).returncode == 0
    # The process window can exist before the web content and keyboard
    # bindings are ready. First require a real page control and focus.
    native["wait_for"](lambda: ready_application(atspi, process, GLib.Error),
                       "Aether toolbar not exposed through accessibility")
    assert chooser["focus_is"](window), "Aether does not own X11 focus"
    assert chooser["xdo"]("key", "--clearmodifiers", "ctrl+shift+p").returncode == 0

    def query_focused(root):
        query = by_name(root, atspi, "Find a command or session")
        return query is not None and query.get_state_set().contains(atspi.StateType.FOCUSED)

    def report_focus(root):
        # Read only fixed labels and state flags; don't print arbitrary names.
        print(json.dumps({
            "case": "AETHER.LOCAL_PREVIEW.NORMAL_PALETTE_FOCUS_FAILURE",
            "aether_x11_focus": chooser["focus_is"](window),
            "query_visible": by_name(root, atspi, "Find a command or session") is not None,
            "dialog_visible": by_name(root, atspi, "Commands", role=atspi.Role.DIALOG) is not None,
        }), flush=True)

    try:
        native["wait_for"](lambda: observe_application(atspi, process, query_focused),
                           "Command palette query did not acquire focus")
    except AssertionError:
        observe_application(atspi, process, report_focus)
        raise
    assert chooser["focus_is"](window), "Aether lost X11 focus before typing"
    assert chooser["xdo"]("type", "--clearmodifiers", "--", "Local file preview").returncode == 0
    open_control(atspi, process, "Local file preview", role=atspi.Role.PUSH_BUTTON)


def app_by_pid(atspi, process):
    assert process.poll() is None, "Test process exited before accessibility inspection"
    desktop = atspi.get_desktop(0)
    if desktop is None:
        return None
    desktop.clear_cache()
    apps = [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]
    matches = [app for app in apps if app is not None and app.get_process_id() == process.pid]
    assert len(matches) <= 1, "Ambiguous application PID"
    return matches[0] if matches else None


def gtk_control(receipt):
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk

    window = Gtk.Window(title="Aether isolated GTK control window")
    button = Gtk.Button(label=CONTROL)
    button.connect("clicked", lambda _: receipt.write_text("activated\n"))
    window.connect("destroy", Gtk.main_quit)
    window.add(button)
    window.show_all()
    Gtk.main()


def verify_gtk_control(atspi, owned, env):
    import sys
    receipt = owned / "gtk-receipt"
    process = subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve()),
                                "--gtk-control", str(receipt)], cwd=owned, env=env,
                               start_new_session=True)
    try:
        open_control(atspi, process, CONTROL, role=atspi.Role.PUSH_BUTTON)
        native["wait_for"](lambda: receipt.is_file() and receipt.read_text() == "activated\n",
                           "GTK action did not produce its independent receipt")
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.GTK_ACCESSIBILITY_CONTROL",
                          "activated": True}), flush=True)
    finally:
        native["stop_driver"](process)


def exercise(binary, owned):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi

    # Use generated fixtures and isolate runtime state for
    # this test. Do not enable WebKit automation: it suppresses file dialogs.
    env = {name: os.environ[name] for name in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")}
    env.update({"HOME": str(owned), "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8",
                "GDK_BACKEND": "x11", "LIBGL_ALWAYS_SOFTWARE": "1",
                "AT_SPI_BUS_ADDRESS": native["private_accessibility_address"]()})
    os.environ["AT_SPI_BUS_ADDRESS"] = env["AT_SPI_BUS_ADDRESS"]
    for name in ("CACHE", "CONFIG", "DATA", "RUNTIME", "STATE"):
        directory = owned / name.lower()
        directory.mkdir(mode=0o700)
        env["XDG_RUNTIME_DIR" if name == "RUNTIME" else f"XDG_{name}_HOME"] = str(directory)
    fixture = owned / "folder-probe"
    (fixture / "src").mkdir(parents=True)
    (fixture / "src" / "probe.tsx").write_text("// isolated fixture\n")
    (fixture / "root.md").write_text("isolated fixture\n")
    Atspi.init()
    verify_gtk_control(Atspi, owned, env)
    with (owned / "app.log").open("wb") as log:
        process = subprocess.Popen([str(binary)], cwd=owned, env=env, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        try:
            focused_palette(Atspi, process)
            # Cancellation must leave the actual preview actions disabled.
            require_preview_controls(Atspi, process, "disabled", "before-single-cancel")
            open_control(Atspi, process, "Select one file", mouse=True)
            control = chooser["choose"](fixture, cancel_only=True)
            print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_SINGLE_DIALOG", "outcome": control}), flush=True)
            assert control == "control-dialog-cancelled", "Single file control did not open and cancel"
            require_preview_controls(Atspi, process, "disabled", "after-single-cancel")
            open_control(Atspi, process, "Select a local folder", mouse=True)
            folder = chooser["choose"](
                fixture, observe_unclosed=lambda title: observe_application(
                    Atspi, process, lambda root: report_unclosed_folder_dialog(Atspi, root, title)),
            )
            print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_FOLDER_DIALOG", "outcome": folder}), flush=True)
            assert folder == "dialog-closed-check-filelist", "Directory selection did not close the chooser"
            # Only assert a distinct scope acknowledgment after the app
            # consumes the actual picker output; dialog closure alone is not admission.
            require_preview_controls(Atspi, process, "enabled", "after-folder-selection")
            native["wait_for"](
                lambda: observe_application(Atspi, process, lambda root: has_two_file_notice(Atspi, root)),
                "No two-file snapshot notice after GTK selection",
            )
            print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NORMAL_FOLDER_SCOPE_NOTICE",
                              "two_file_scope_visible": True}), flush=True)
        finally:
            native["stop_driver"](process)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path, nargs="?")
    parser.add_argument("--gtk-control", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if any(not os.environ.get(name) for name in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")):
        parser.error("run with authenticated disposable Xvfb and dbus-run-session")
    if args.gtk_control is not None:
        gtk_control(args.gtk_control)
        return
    if args.aether is None:
        parser.error("supply the normally launched Aether binary")
    binary = args.aether.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="aether-folder-probe-") as directory:
        exercise(binary, Path(directory))


if __name__ == "__main__":
    main()
