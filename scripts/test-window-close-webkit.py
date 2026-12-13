#!/usr/bin/env python3
"""Verify native window close protection with work in a parked local PTY."""
import argparse
import contextlib
import json
import os
import re
import runpy
import shlex
import shutil
import signal
import subprocess
from pathlib import Path

shared = runpy.run_path(str(Path(__file__).with_name("test-remote-project-webkit.py")))
native = shared["native"]
wait = shared["wait"]


def owned_desktop(pid, owned):
    try:
        environment = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
    except (FileNotFoundError, PermissionError, ProcessLookupError):
        return False
    return os.fsencode(f"XDG_STATE_HOME={owned / 'state'}") in environment


@contextlib.contextmanager
def window_controls(owned, backend):
    if backend == "wayland":
        runtime = owned / "runtime"
        socket = next(runtime.glob("sway-ipc.*.sock"))

        def tree_nodes(node):
            yield node
            for child in node.get("nodes", []) + node.get("floating_nodes", []):
                yield from tree_nodes(child)

        def named(title):
            tree = json.loads(subprocess.check_output(["swaymsg", "-s", socket, "-r", "-t", "get_tree"], timeout=5))
            return next((node for node in tree_nodes(tree)
                         if node["name"] == title and node.get("pid") and owned_desktop(node["pid"], owned)), None)

        def request(window):
            subprocess.run(["swaymsg", "-s", socket, f"[con_id={window['id']}] kill"], check=True, capture_output=True, timeout=5)

        def respond(window, accept):
            import gi

            gi.require_version("Atspi", "2.0")
            from gi.repository import Atspi, GLib

            Atspi.init()
            label = "Close window" if accept else "Cancel"

            def modal_button():
                # A GtkMessageDialog can expose its primary message as the
                # accessible name, independently of its compositor title.
                desktop = Atspi.get_desktop(0)
                try:
                    for index in range(desktop.get_child_count()):
                        application = desktop.get_child_at_index(index)
                        if application is None or application.get_process_id() != window["pid"]:
                            continue
                        for child in range(application.get_child_count()):
                            dialog = application.get_child_at_index(child)
                            if (dialog is not None and dialog.get_state_set().contains(Atspi.StateType.SHOWING)
                                    and (dialog.get_role() in (Atspi.Role.DIALOG, Atspi.Role.ALERT)
                                         or dialog.get_name().startswith("Close Aether"))):
                                button = next((node for node in shared["folder_descendants"](dialog)
                                               if node.get_role() == Atspi.Role.PUSH_BUTTON and node.get_name() == label
                                               and node.get_state_set().contains(Atspi.StateType.SENSITIVE)), None)
                                if button is not None:
                                    return button
                except GLib.GError as error:
                    if error.domain != "atspi_error" or "does not exist" not in error.message:
                        raise
                return None

            button = wait(modal_button, f"Native {label} button is unavailable")
            assert button.get_action_iface().do_action(0)

        yield named, request, respond
        return

    manager = shutil.which("metacity") or shutil.which("openbox")
    if not manager:
        raise RuntimeError("The disposable X11 display requires Metacity or Openbox")
    environment = os.environ | {"XDG_CONFIG_HOME": str(owned / "config"), "XDG_CACHE_HOME": str(owned / "cache")}
    process = subprocess.Popen([manager, "--sm-disable"], env=environment, start_new_session=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        def manager_ready():
            if process.poll() is not None:
                raise RuntimeError("The disposable X11 window manager exited")
            info = subprocess.run(["xprop", "-root", "_NET_SUPPORTING_WM_CHECK"], check=False,
                                  capture_output=True, text=True, timeout=5)
            return "window id #" in info.stdout

        wait(manager_ready, "The disposable X11 window manager did not claim the display")

        def named(title):
            matches = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", f"^{title}$"],
                                     check=False, capture_output=True, text=True, timeout=5)
            for window in matches.stdout.split():
                pid = subprocess.run(["xdotool", "getwindowpid", window], check=False,
                                     capture_output=True, text=True, timeout=5)
                if pid.stdout.strip().isdigit() and owned_desktop(int(pid.stdout), owned):
                    return window
            return None

        def key(window, sequence):
            # Metacity publishes _NET_SUPPORTING_WM_CHECK before it has
            # taken over pre-existing windows or installed Alt+F4.
            def managed():
                if process.poll() is not None:
                    raise RuntimeError("The disposable X11 window manager exited")
                clients = subprocess.check_output(
                    ["xprop", "-root", "_NET_CLIENT_LIST"], text=True, timeout=5)
                return int(window) in {int(x, 16) for x in re.findall(r"0x[0-9a-fA-F]+", clients)}

            wait(managed, "The window manager did not adopt the target window")
            subprocess.run(["xdotool", "windowactivate", "--sync", window], check=True, timeout=5)
            wait(lambda: subprocess.run(["xdotool", "getactivewindow"], capture_output=True,
                                         text=True, timeout=5).stdout.strip() == window,
                 "The target window never received focus")
            subprocess.run(["xdotool", "key", "--clearmodifiers", sequence], check=True, timeout=5)

        yield named, lambda window: key(window, "alt+F4"), lambda window, accept: key(window, "alt+c" if accept else "Return")
    finally:
        native["stop_driver"](process)


def exercise(driver, owned, backend):
    def state():
        return driver.execute(native["READ"])

    def send(command):
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: state()["writable"] and not state()["draft"], "Input did not finish")

    def identity(label, command=None):
        receipt = owned / f"{label}.pid"
        write_pid = f'printf "%s\\n" "$$" > {shlex.quote(str(receipt))}'
        send(write_pid if not command else "sh -c " + shlex.quote(f"{write_pid}; exec {command}"))
        wait(lambda: receipt.is_file() and receipt.stat().st_size > 0, f"Missing {label} process receipt")
        return native["shell_identity"](receipt)

    driver.type("#open", "\ue007")
    wait(lambda: state()["writable"], "First local PTY did not open")
    first = identity("first-shell")
    job = identity("foreground-job", "sleep 600")
    try:
        driver.type("#new-local-tab", "\ue007")
        wait(lambda: state()["writable"] and len(state()["tabs"]) == 2, "The work pane did not park")
        idle = identity("idle-shell")
        with window_controls(owned, backend) as (named, request, respond):
            window = wait(lambda: named("Aether"), "Owned Aether window is unavailable")
            request(window)
            dialog = wait(lambda: named("Close Aether"), "The native close warning did not open")
            respond(dialog, False)
            wait(lambda: named("Close Aether") is None, "The default Cancel response did not dismiss the warning")
            assert named("Aether") and state()["writable"]
            assert all(native["birth"](pid) == birth for pid, birth in (first, idle, job))

            request(window)
            dialog = wait(lambda: named("Close Aether"), "The second close warning did not open")
            respond(dialog, True)
            wait(lambda: named("Aether") is None, "The explicitly confirmed close did not end the window")
            wait(lambda: all(native["birth"](pid) != birth for pid, birth in (first, idle)),
                 "The confirmed close did not end the local shells")
    finally:
        if native["birth"](job[0]) == job[1]:
            os.kill(job[0], signal.SIGKILL)
    print(json.dumps({"case": "PRODUCT.TERMINAL.WINDOW.CLOSE.NATIVE.001", "result": "passed", "backend": backend,
                      "checks": ["parked foreground job prompted", "native Cancel preserved both PTYs and job",
                                 "explicit native button closed the window and both local PTYs"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--runner-ssh-config", action="store_true")
    args = parser.parse_args()
    shared["exercise"](args.aether.resolve(strict=True), args.helper.resolve(strict=True), args.backend,
                       args.compositor_libraries, use_runner_config=args.runner_ssh_config,
                       terminal_flow=lambda driver, owned: exercise(driver, owned, args.backend),
                       accessibility=args.backend == "wayland")
