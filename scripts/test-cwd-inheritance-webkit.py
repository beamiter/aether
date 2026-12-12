#!/usr/bin/env python3
"""Native observed cwd inheritance for duplicate and fresh split PTYs."""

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
            "bridge/src/live.rs",
            "src-tauri/src/local_sessions.rs",
            "scripts/test-two-local-webkit.py",
            "scripts/test-cwd-inheritance-webkit.py",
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
        first_directory = owned / "工程 dir ; $(literal)"
        other_directory = owned / "second working directory"
        first_directory.mkdir()
        other_directory.mkdir()
        if args.startup_directory:
            flags = ["-d", str(first_directory)]
            if args.integrated:
                flags.extend(["--mode", "block"])
            opened = driver.request(
                "POST",
                "/session",
                {
                    "capabilities": {
                        "alwaysMatch": {
                            "webkitgtk:browserOptions": {
                                "binary": str(binary),
                                "args": flags,
                            }
                        },
                        "firstMatch": [{}],
                    }
                },
                timeout=25,
            )
            driver.session = opened["sessionId"]
        else:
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

        def command(text):
            wait(lambda: state()["writable"], "terminal writer unavailable")
            if args.integrated:
                wait(
                    lambda: driver.execute(
                        "return !document.querySelector('#workflows').disabled;"
                    ),
                    "jsh has not reached its input-ready prompt",
                )
                wait(lambda: "❯" in snapshot(), "jsh initial prompt was not painted")
            driver.type("#input", text)
            driver.click("#send")
            wait(
                lambda: state()["writable"] and not state()["draft"],
                "shell input did not settle",
            )

        def identify(label, expected):
            pidfile = owned / (label + ".pid")
            cwdfile = owned / (label + ".cwd")
            homefile = owned / (label + ".home")
            logical = owned / (label + ".pwd")
            command(
                "/bin/pwd -P > "
                + shlex.quote(str(cwdfile))
                + "; printf '%s' \"$$\" > "
                + shlex.quote(str(pidfile))
                + "; printf '%s' \"$HOME\" > "
                + shlex.quote(str(homefile))
                + "; printf '%s' \"$PWD\" > "
                + shlex.quote(str(logical))
            )
            wait(
                lambda: (
                    cwdfile.is_file()
                    and pidfile.is_file()
                    and homefile.is_file()
                    and logical.is_file()
                    and pidfile.read_text().strip()
                ),
                "child did not report cwd and pid",
            )
            require(
                cwdfile.read_text().strip() == str(expected),
                f"{label} launched in wrong cwd",
            )
            require(homefile.read_text() == env["HOME"], "cwd inheritance changed HOME")
            require(
                logical.read_text() == str(expected),
                "shell PWD does not match inherited directory",
            )
            pid, birth = F["shell_identity"](pidfile)
            tty = str(Path(f"/proc/{pid}/fd/0").readlink())
            require(birth and tty.startswith("/dev/pts/"), "not a live distinct PTY")
            result = {
                "epoch": state()["current_tab"],
                "pid": pid,
                "birth": birth,
                "tty": tty,
                "cwd": str(expected),
            }
            identities.append(result)
            return result

        try:
            if args.startup_directory:
                wait(
                    lambda: driver.execute(
                        "return document.readyState==='complete' && Boolean(window.__TAURI__?.core?.invoke) && Boolean(document.querySelector('#input'));"
                    ),
                    "startup page not loaded",
                )
            else:
                wait(lambda: F["opened_page"](driver), "native page not loaded")
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
            if not args.startup_directory:
                driver.click("#open-integrated" if args.integrated else "#open")
            wait(lambda: state()["writable"], "source shell unavailable")
            if not args.startup_directory:
                command("cd " + shlex.quote(str(first_directory)))
            parent = identify("parent", first_directory)
            driver.click("#local-tab-duplicate")
            wait(
                lambda: state()["writable"] and len(state()["tabs"]) == 2,
                "duplicate did not open",
            )
            duplicate = identify("duplicate", first_directory)
            driver.click("#split-focused-rows")
            wait(
                lambda: state()["writable"] and len(state()["tabs"]) == 2,
                "retained split did not settle",
            )
            driver.click("#split-focused-columns")
            wait(
                lambda: state()["writable"] and len(state()["tabs"]) == 3,
                "fresh split did not spawn",
            )
            split = identify("split", first_directory)
            F["click_tab"](driver, parent["epoch"])
            wait(
                lambda: (
                    state()["current_tab"] == parent["epoch"] and state()["writable"]
                ),
                "focused source unavailable",
            )
            command("cd " + shlex.quote(str(other_directory)))
            wait(
                lambda: (
                    Path(f"/proc/{parent['pid']}/cwd").readlink() == other_directory
                ),
                "focused shell did not finish changing directory",
            )
            driver.click("#local-tab-duplicate")
            wait(
                lambda: state()["writable"] and len(state()["tabs"]) == 4,
                "focused duplicate did not spawn",
            )
            identify("focused", other_directory)
            require(
                Path(f"/proc/{duplicate['pid']}/cwd").readlink() == first_directory,
                "duplicate changed a sibling cwd",
            )
            require(
                Path(f"/proc/{split['pid']}/cwd").readlink() == first_directory,
                "focused clone changed split cwd",
            )
            require(
                len({item["pid"] for item in identities}) == 4
                and len({item["tty"] for item in identities}) == 4,
                "clone reused process identity",
            )
            require(
                all(F["birth"](item["pid"]) == item["birth"] for item in identities),
                "source process was restarted",
            )
            for item in reversed(identities):
                if state()["current_tab"] != item["epoch"]:
                    F["click_tab"](driver, item["epoch"])
                wait(
                    lambda item=item: (
                        state()["current_tab"] == item["epoch"] and state()["writable"]
                    ),
                    "owned shell unavailable for close",
                )
                driver.close_terminal()
                wait(
                    lambda item=item: F["birth"](item["pid"]) != item["birth"],
                    "owned child not reaped",
                )
            result = {
                "case_id": "PRODUCT.CWD_INHERITANCE.NATIVE.001",
                "result": "passed",
                "backend": args.backend,
                "binary_sha256": args.sha256,
                "integrated": args.integrated,
                "cli_initial_directory": args.startup_directory,
                "duplicate_inherits_exact_cwd": True,
                "fresh_split_inherits_exact_cwd": True,
                "focused_source_selected": True,
                "home_preserved": True,
                "four_distinct_ptys_and_all_children_reaped": True,
                "identities": identities,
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
    parser.add_argument("--integrated", action="store_true")
    parser.add_argument("--startup-directory", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
