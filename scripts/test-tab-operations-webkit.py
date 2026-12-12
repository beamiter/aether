#!/usr/bin/env python3
"""Native tab name, ordering, pin, mark and duplicate PTY oracle."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import runpy
import shlex
import socket
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
F = runpy.run_path(str(HERE / "test-two-local-webkit.py"))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def run(args):
    binary = args.binary.absolute()
    require(binary.is_file() and not binary.is_symlink() and os.access(binary, os.X_OK), "regular executable required")
    require(digest(binary) == args.sha256, "unexpected native executable")
    before_sources = {name: digest(HERE.parent / name) for name in
                      ["web/app.js", "web/local-layout.js", "scripts/test-two-local-webkit.py", "scripts/test-tab-operations-webkit.py"]}
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=False)
    last_state = None
    with tempfile.TemporaryDirectory(prefix="aether-layout-", ignore_cleanup_errors=True) as temporary, contextlib.ExitStack() as cleanup:
        owned = Path(temporary)
        env = {key: os.environ[key] for key in ["PATH", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"] if key in os.environ}
        env.update(GDK_BACKEND=args.backend, LC_ALL="C.UTF-8", LIBGL_ALWAYS_SOFTWARE="1", AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", TAURI_WEBVIEW_AUTOMATION="true")
        for key in ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]:
            folder = owned / key
            folder.mkdir(mode=0o700)
            env[key] = str(folder)

        def spawn(command, name, environment=env):
            log = cleanup.enter_context((output / name).open("wb"))
            process = subprocess.Popen(command, cwd=owned, env=environment, stdin=subprocess.DEVNULL,
                                       stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(F["stop_driver"], process)
            return process

        if args.backend == "wayland":
            env.pop("DISPLAY", None)
            env.pop("XAUTHORITY", None)
            config = owned / "sway.conf"
            config.write_text("xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n")
            compositor = spawn(["sway", "--unsupported-gpu", "-c", str(config)], "sway.log",
                               dict(env, WLR_BACKENDS="headless", WLR_RENDERER="pixman", WLR_LIBINPUT_NO_DEVICES="1"))

            def display():
                require(compositor.poll() is None, "private compositor exited")
                return next((p.name for p in Path(env["XDG_RUNTIME_DIR"]).glob("wayland-*") if p.is_socket()), None)

            env["WAYLAND_DISPLAY"] = F["wait_for"](display, "private Wayland display did not listen")
            spawn(["wtype", "-s", "600000", "-k", "F24"], "seat.log")
        else:
            require(env.get("DISPLAY") and env.get("XAUTHORITY"), "run with authenticated private Xvfb")
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        web = spawn(["WebKitWebDriver", "--host=127.0.0.1", f"--port={port}"], "webdriver.log")
        driver = F["Driver"](port)

        def ready():
            require(web.poll() is None, "WebKitWebDriver exited")
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        F["wait_for"](ready, "WebDriver did not listen")
        driver.open(binary)
        cleanup.callback(driver.close)

        def state():
            nonlocal last_state
            last_state = driver.execute(F["READ"])
            return last_state

        def wait(predicate, label):
            return F["wait_for"](predicate, label, timeout=20)

        def snapshot():
            driver.click("#copy-visible")
            return state()["dump"]

        identities = []

        def identity(label):
            pidfile = owned / (label + ".pid")
            command = "printf '%s' \"$$\" > " + shlex.quote(str(pidfile)) + "; printf '\\nTAB_" + label + "\\n'"
            driver.type("#input", command)
            driver.click("#send")
            wait(lambda: pidfile.is_file() and pidfile.read_text().strip(), "shell identity was not written")
            pid, birth = F["shell_identity"](pidfile)
            tty = str(Path(f"/proc/{pid}/fd/0").readlink())
            require(birth and tty.startswith("/dev/pts/"), "tab lacks live PTY")
            wait(lambda: state()["writable"] and not state()["draft"], "shell input did not settle")
            wait(lambda: "TAB_" + label in snapshot(), "tab output not rendered")
            result = {"pid": pid, "birth": birth, "tty": tty}
            identities.append(result)
            return result

        def current(number):
            return state()["current_tab"] == number and state()["writable"]

        def labels():
            return driver.execute("return Array.from(document.querySelectorAll('#local-tab-list button'), b => b.textContent);")

        try:
            wait(lambda: F["opened_page"](driver), "native page did not load")
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
            driver.click("#open")
            wait(lambda: state()["writable"] and len(state()["tabs"]) == 1, "first tab unavailable")
            first_epoch = state()["current_tab"]
            first = identity("FIRST")
            driver.click("#local-tab-rename-open")
            driver.type('#local-tab-rename input', "Build 中文")
            driver.click('#local-tab-rename button[type="submit"]')
            wait(lambda: labels() == ["Build 中文"], "tab rename not displayed")
            driver.click("#local-tab-mark")
            wait(lambda: "★" in labels()[0], "tab mark not displayed")
            driver.click("#local-tab-pin")
            wait(lambda: "📌" in labels()[0], "tab pin not displayed")
            driver.click("#close")
            wait(lambda: "Unpin" in state()["status"], "pinned close did not explain unpin action")
            require(F["birth"](first["pid"]) == first["birth"], "pin allowed shell termination")
            driver.click("#local-tab-duplicate")
            wait(lambda: state()["writable"] and len(state()["tabs"]) == 2, "duplicate did not open new tab")
            second_epoch = state()["current_tab"]
            second = identity("SECOND")
            require(first["pid"] != second["pid"] and first["tty"] != second["tty"], "duplicate reused the existing PTY")
            F["click_tab"](driver, first_epoch)
            wait(lambda: current(first_epoch), "first shell could not reactivate")
            driver.click("#local-tab-pin")
            F["click_tab"](driver, second_epoch)
            wait(lambda: current(second_epoch), "second shell could not reactivate")
            driver.click("#local-tab-left")
            wait(lambda: state()["tabs"] == [second_epoch, first_epoch], "tab reorder not displayed")
            require(current(second_epoch), "reorder changed active shell")
            driver.click("#split-local")
            wait(lambda: state()["split"] and state()["peer_geometry"], "split did not expose retained peer")
            driver.type("#input", "DO_NOT_EXECUTE_TAB_DRAFT")
            driver.click("#local-tab-right")
            wait(lambda: state()["tabs"] == [first_epoch, second_epoch], "second reorder not displayed")
            require(state()["draft"] == "DO_NOT_EXECUTE_TAB_DRAFT", "reorder lost parked shell draft")
            require(all(F["birth"](item["pid"]) == item["birth"] for item in identities), "reorder restarted a PTY")
            saved = driver.execute("return JSON.parse(localStorage.getItem('aether.local-shell-layout.v5')).layout;")
            require(saved["tabs"][0]["title"] == "Build 中文" and saved["tabs"][0]["marked"] is True, "tab metadata not persisted")
            require(saved["active"] == 1 and len(saved["panes"]) == 2, "reorder did not persist active and split indices")
            driver.clear("#input")
            driver.click("#split-local")
            wait(lambda: not state()["split"], "split did not collapse")
            for number, item in [(second_epoch, second), (first_epoch, first)]:
                if state()["current_tab"] != number:
                    F["click_tab"](driver, number)
                    wait(lambda: current(number), "shell unavailable for owned teardown")
                driver.close_terminal()
                wait(lambda: F["birth"](item["pid"]) != item["birth"], "closed tab child not reaped")
            result = {"case_id": "PRODUCT.TABS.NATIVE.001", "result": "passed", "backend": args.backend,
                      "binary_sha256": args.sha256, "rename_mark_pin_persisted": True,
                      "pinned_close_protects_pty": True, "duplicate_uses_fresh_pty": True,
                      "reorder_preserves_shells_draft_and_split": True,
                      "all_owned_children_reaped": True, "identities": identities, "saved_layout": saved}
            (output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
        except BaseException:
            (output / "failure-state.json").write_text(json.dumps(last_state, indent=2) + "\n")
            raise
    require(digest(binary) == args.sha256, "native executable changed")
    require(all(digest(HERE.parent / name) == value for name, value in before_sources.items()), "source changed during native test")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
