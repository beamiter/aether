#!/usr/bin/env python3
"""Native eight-tab per-directory restart, mixed plain/jsh and failed-path recovery."""

import argparse
import contextlib
import hashlib
import json
import os
import runpy
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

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
    require(
        binary.is_file() and not binary.is_symlink() and os.access(binary, os.X_OK),
        "regular executable required",
    )
    require(digest(binary) == args.sha256, "unexpected native executable")
    before_sources = {
        name: digest(HERE.parent / name)
        for name in [
            "web/app.js",
            "web/local-layout.js",
            "web/layout-directories.js",
            "src-tauri/src/local_sessions.rs",
            "bridge/src/live.rs",
            "scripts/test-two-local-webkit.py",
            "scripts/test-layout-cwd-webkit.py",
        ]
    }
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=False)
    last_state = None
    with (
        tempfile.TemporaryDirectory(
            prefix="aether-layout-", ignore_cleanup_errors=True
        ) as temporary,
        contextlib.ExitStack() as cleanup,
    ):
        owned = Path(temporary)
        env = {
            key: os.environ[key]
            for key in ["PATH", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"]
            if key in os.environ
        }
        env.update(
            GDK_BACKEND=args.backend,
            LC_ALL="C.UTF-8",
            LIBGL_ALWAYS_SOFTWARE="1",
            AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", TAURI_WEBVIEW_AUTOMATION="true",
        )
        for key in [
            "HOME",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_STATE_HOME",
            "XDG_CACHE_HOME",
            "XDG_RUNTIME_DIR",
        ]:
            folder = owned / key
            folder.mkdir(mode=0o700)
            env[key] = str(folder)

        def spawn(command, name, environment=env):
            log = cleanup.enter_context((output / name).open("wb"))
            process = subprocess.Popen(
                command,
                cwd=owned,
                env=environment,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            cleanup.callback(F["stop_driver"], process)
            return process

        if args.backend == "wayland":
            env.pop("DISPLAY", None)
            env.pop("XAUTHORITY", None)
            config = owned / "sway.conf"
            config.write_text(
                "xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n"
            )
            compositor = spawn(
                ["sway", "--unsupported-gpu", "-c", str(config)],
                "sway.log",
                dict(
                    env,
                    WLR_BACKENDS="headless",
                    WLR_RENDERER="pixman",
                    WLR_LIBINPUT_NO_DEVICES="1",
                ),
            )

            def display():
                require(compositor.poll() is None, "private compositor exited")
                return next(
                    (
                        p.name
                        for p in Path(env["XDG_RUNTIME_DIR"]).glob("wayland-*")
                        if p.is_socket()
                    ),
                    None,
                )

            env["WAYLAND_DISPLAY"] = F["wait_for"](
                display, "private Wayland display did not listen"
            )
            spawn(["wtype", "-s", "600000", "-k", "F24"], "seat.log")
        else:
            require(
                env.get("DISPLAY") and env.get("XAUTHORITY"),
                "run with authenticated private Xvfb",
            )
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        web = spawn(
            ["WebKitWebDriver", "--host=127.0.0.1", f"--port={port}"], "webdriver.log"
        )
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

        before = []
        after = []
        directories = [
            owned / f"workspace-{index} 中文 ; literal" for index in range(8)
        ]
        for directory in directories:
            directory.mkdir()
        forbidden = owned / "draft-executed"

        def saved():
            return driver.execute(
                "return JSON.parse(localStorage.getItem('aether.local-shell-layout.v5')||'null')?.layout;"
            )

        def input_ready(index):
            wait(lambda: state()["writable"], "terminal writer unavailable")
            if index % 2:
                wait(
                    lambda: driver.execute(
                        "return !document.querySelector('#workflows').disabled;"
                    ),
                    "jsh has not reached its input-ready prompt",
                )
                wait(lambda: "❯" in snapshot(), "jsh initial prompt was not painted")

        def identity(index, label):
            input_ready(index)
            pidfile = owned / f"{label}-{index}.pid"
            cwdfile = owned / f"{label}-{index}.cwd"
            command = (
                "/bin/pwd -P > "
                + shlex.quote(str(cwdfile))
                + "; printf '%s' \"$$\" > "
                + shlex.quote(str(pidfile))
            )
            driver.type("#input", command)
            driver.click("#send")
            wait(
                lambda: (
                    pidfile.is_file()
                    and cwdfile.is_file()
                    and pidfile.read_text().strip()
                ),
                "PTY identity not reported",
            )
            require(
                cwdfile.read_text().strip() == str(directories[index]),
                "restored tab has another tab's cwd",
            )
            wait(
                lambda: state()["writable"] and not state()["draft"],
                "input did not settle",
            )
            pid, birth = F["shell_identity"](pidfile)
            return {
                "epoch": state()["current_tab"],
                "pid": pid,
                "birth": birth,
                "tty": str(Path(f"/proc/{pid}/fd/0").readlink()),
                "cwd": str(directories[index]),
            }

        def fresh():
            wait(lambda: F["opened_page"](driver), "native page unavailable")
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})

        try:
            fresh()
            for index in range(8):
                driver.click(
                    "#open"
                    if index == 0
                    else "#new-jsh-tab"
                    if index % 2
                    else "#new-local-tab"
                )
                wait(
                    lambda index=index: (
                        len(state()["tabs"]) == index + 1 and state()["writable"]
                    ),
                    "tab not opened",
                )
                input_ready(index)
                driver.type("#input", "cd " + shlex.quote(str(directories[index])))
                driver.click("#send")
                before.append(identity(index, "before"))
                driver.type("#input", "touch " + shlex.quote(str(forbidden)))
            epochs = [entry["epoch"] for entry in before]
            for target, axis in [
                (7, "columns"),
                (7, "rows"),
                (0, "rows"),
                (7, "columns"),
                (1, "columns"),
                (0, "columns"),
                (2, "columns"),
            ]:
                F["click_tab"](driver, epochs[target])
                wait(
                    lambda target=target: (
                        state()["current_tab"] == epochs[target] and state()["writable"]
                    ),
                    "split target unavailable",
                )
                driver.click("#split-focused-" + axis)
            F["click_tab"](driver, epochs[2])
            wait(
                lambda: state()["current_tab"] == epochs[2] and state()["writable"],
                "saved active tab not selected",
            )
            wait(
                lambda: (
                    (record := saved())
                    and len(record["tabs"]) == 8
                    and record.get("tree")
                    and [tab.get("cwd") for tab in record["tabs"]]
                    == [str(path) for path in directories]
                ),
                "native directories were not checkpointed for all8tabs",
            )
            original = saved()
            original_storage = driver.execute(
                "return localStorage.getItem('aether.local-shell-layout.v5');"
            )
            require(original["active"] == 2, "saved active tab changed")
            require(
                [tab["shell"] for tab in original["tabs"]] == ["plain", "jsh"] * 4,
                "mixed shell identities not checkpointed",
            )
            require(
                all(
                    not {"session", "owner", "draft", "command"} & tab.keys()
                    for tab in original["tabs"]
                ),
                "layout persisted process authority or input",
            )
            driver.close()
            for entry in before:
                wait(
                    lambda entry=entry: F["birth"](entry["pid"]) != entry["birth"],
                    "pre-restart child not reaped",
                )
            driver.open(binary)
            fresh()
            require(
                not state()["tabs"] and not state()["writable"],
                "restart launched without explicit restore",
            )
            driver.click("#restore-local-layout")
            wait(
                lambda: (
                    len(state()["tabs"]) == 8
                    and state()["writable"]
                    and "Opened8freshshells" in state()["status"].replace(" ", "")
                ),
                "eight-tab cwd restore incomplete",
            )
            require(
                state()["current_tab"] == state()["tabs"][2],
                "active tab identity not restored",
            )
            require(saved()["tree"] == original["tree"], "restored topology changed")
            require(
                [tab.get("paneId") for tab in saved()["tabs"]]
                == [tab.get("paneId") for tab in original["tabs"]],
                "jsh pane history identities changed",
            )
            restored_epochs = state()["tabs"]
            for index, epoch in enumerate(restored_epochs):
                F["click_tab"](driver, epoch)
                wait(
                    lambda epoch=epoch: (
                        state()["current_tab"] == epoch and state()["writable"]
                    ),
                    "restored pane not writable",
                )
                require(not state()["draft"], "restored an unsent draft")
                after.append(identity(index, "after"))
            require(not forbidden.exists(), "restart executed an unsent command")
            require(
                not {entry["pid"] for entry in before}
                & {entry["pid"] for entry in after},
                "restart reused an old child",
            )
            for entry in reversed(after):
                if state()["current_tab"] != entry["epoch"]:
                    F["click_tab"](driver, entry["epoch"])
                wait(
                    lambda entry=entry: (
                        state()["current_tab"] == entry["epoch"] and state()["writable"]
                    ),
                    "restored child not selectable",
                )
                driver.close_terminal(keyboard=True)
                wait(
                    lambda entry=entry: F["birth"](entry["pid"]) != entry["birth"],
                    "restored child not reaped",
                )
            # A known missing later cwd must fail before even the first PTY starts.
            driver.execute(
                "localStorage.setItem('aether.local-shell-layout.v5',arguments[0]);",
                [original_storage],
            )
            directories[5].rmdir()
            driver.close()
            driver.open(binary)
            fresh()
            driver.click("#restore-local-layout")
            wait(
                lambda: "Cannot open saved working directory" in state()["status"],
                "missing saved directory was not explained",
            )
            require(
                not state()["tabs"] and not state()["writable"],
                "missing cwd partially launched the layout",
            )
            require(
                driver.execute(
                    "return localStorage.getItem('aether.local-shell-layout.v5');"
                )
                == original_storage,
                "failed restore overwrote protected checkpoint",
            )
            result = {
                "case_id": "PRODUCT.LAYOUT_CWD.NATIVE.001",
                "result": "passed",
                "backend": args.backend,
                "binary_sha256": args.sha256,
                "eight_distinct_directories": True,
                "mixed_plain_jsh_preserved": True,
                "all_pane_identities_and_tree_restored": True,
                "no_draft_execution": True,
                "missing_directory_preflight_no_partial_pty": True,
                "previous_checkpoint_preserved_on_failure": True,
                "all_owned_children_reaped": True,
                "before": before,
                "after": after,
                "saved_layout": original,
            }
        except BaseException:
            with contextlib.suppress(Exception):
                driver.type("#copy-visible", "\ue007")
                last_state = state()
            (output / "failure-state.json").write_text(
                json.dumps(last_state, indent=2) + "\n"
            )
            raise
    require(digest(binary) == args.sha256, "native executable changed")
    require(
        all(
            digest(HERE.parent / name) == value
            for name, value in before_sources.items()
        ),
        "source changed during native test",
    )

    (output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
