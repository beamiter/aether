#!/usr/bin/env python3
"""Run the pinned terminal-family PTY keyboard oracle against Aether on a private display."""
import argparse
import json
import os
from pathlib import Path
import runpy
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time


def locked_core():
    """Use exactly the family fixture shipped by this app's Cargo revision."""
    manifest = Path(__file__).resolve().parents[1] / "session/Cargo.toml"
    host = subprocess.check_output(["rustc", "--print", "host-tuple"], text=True).strip()
    packages = json.loads(subprocess.check_output([
        "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
        "--manifest-path", str(manifest), "--filter-platform", host,
    ]))["packages"]
    engines = [Path(p["manifest_path"]).parents[2] for p in packages if p["name"] == "jterm_engine"]
    if len(engines) != 1:
        raise RuntimeError("expected one locked jterm_engine checkout")
    return engines[0]


def await_terminal_fit(timeout=10):
    # A direct child can negotiate keyboard mode before the WebView receives
    # open_shell. The fresh profile queues its first resize after focusing the
    # input surface. Block SIGWINCH before inspecting the initial 80x24 grid so
    # a resize between the size check and the wait cannot be missed.
    changes = {signal.SIGWINCH}
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, changes)
    try:
        deadline = time.monotonic() + timeout
        while True:
            grid = os.get_terminal_size(0)
            if min(grid) > 0 and grid != (80, 24):
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"no initial Aether PTY fit, still at {grid}")
            signal.sigtimedwait(changes, remaining)
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def run(args, state):
    core = (args.core or locked_core()).resolve(strict=True)
    oracle = core / "tests/terminal-family/native_keyboard.py"
    family = runpy.run_path(str(oracle))
    wait_for, digest = family["wait_for"], family["digest"]
    binary = args.binary.resolve(strict=True)
    root = args.output.resolve()
    root.mkdir(mode=0o700)
    backend = "wayland" if args.wayland_keyboard else "x11"
    suites = ["ime"] if args.wayland_ime else ([args.suite] if args.suite else family["SUITES"])
    cases = family["vectors"](suites, "aether")
    report = dict(app="aether", status="failed", mode=args.mode, display=backend,
                  binary_sha256=digest(binary), driver_sha256=digest(oracle), passed=[],
                  vector_sha256={s: digest(oracle if s in family["LOCAL_SUITES"]
                                           else family["ORACLES"] / f"keyboard_{s}.py") for s in suites})
    environment = dict(LANG="C.UTF-8", SHELL="/bin/bash", GDK_BACKEND=backend,
                       GSETTINGS_BACKEND="memory", GIO_USE_VFS="local", LIBGL_ALWAYS_SOFTWARE="1",
                       WEBKIT_DISABLE_DMABUF_RENDERER="1", LP_NUM_THREADS="2",
                       JTERM_WORKSPACE_STATE_DIR=str(state), AETHER_AGENT_WORKSPACE="0")
    for name in ("HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
                 "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"):
        directory = (state if name == "XDG_RUNTIME_DIR" else root) / name
        directory.mkdir()
        environment[name] = str(directory)
    destination = root / "pty"
    destination.mkdir()
    launch_dir = root / "bin"
    launch_dir.mkdir()
    environment["PATH"] = f"{launch_dir}:{os.environ['PATH']}"
    # Launch the unmodified byte witness in the foreground of the real jsh
    # PTY by typing a short command supported by both display fixtures.
    witness = launch_dir / "a"
    command = [sys.executable, "-B", str(oracle), "witness", str(destination),
               "aether", args.mode, backend, *suites]
    witness.write_text("#!/bin/sh\nexec " + shlex.join(command) + "\n")
    witness.chmod(0o700)
    launch = [str(binary), "--no-restore"]
    ready = root / "shell-started"
    if args.mode == "terminal":
        launch += ["--execute", sys.executable, "-B", str(Path(__file__).resolve()),
                   "--after-terminal-fit", str(witness)]
    else:
        jsh = shutil.which("jsh")
        if not jsh:
            raise RuntimeError("integrated presentation requires jsh on PATH")
        launcher = launch_dir / "jsh"
        launcher.write_text(f'#!/bin/sh\ntouch {shlex.quote(str(ready))}\nexec {shlex.quote(jsh)} "$@"\n')
        launcher.chmod(0o700)
        launch += ["--mode", args.mode]
    children = []

    def spawn(name, argv, **kwargs):
        with (root / f"{name}.log").open("wb") as log:
            child = subprocess.Popen(argv, cwd=root, env=environment, stderr=log, **kwargs)
        children.append(child)
        return child

    try:
        host = spawn("host", [str(binary), "--jterm-session-host"], stdout=subprocess.DEVNULL)
        wait_for(host, "isolated session host", (state / "run/host.sock").is_socket)
        if args.wayland_keyboard:
            app, key = family["wayland"](root, environment, spawn, launch, args.wayland_keyboard,
                                         report, args.wayland_ime)
        else:
            app, key = family["x11"](environment, spawn, launch)
        if "plain_release" in suites or "paste" in suites:
            marker = family["PASTE_TEXT"] if "paste" in suites else b"jterm-private-clipboard"
            family["seed_clipboard"](environment, spawn, marker)
        if args.mode != "terminal":
            wait_for(app, "jsh launch", ready.is_file)
            time.sleep(.5)  # allow the initial geometry and focus receipt to settle
            key("a", "Return")
        family["drive"](app, destination, cases, key, report, environment, spawn)
        if digest(binary) != report["binary_sha256"] or host.poll() is not None:
            raise RuntimeError("binary or session host changed during the test")
        report["status"] = "passed"
        print(json.dumps(report))
    finally:
        for child in reversed(children):
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
        (root / "report.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) == 3 and sys.argv[1] == "--after-terminal-fit":
        await_terminal_fit()
        os.execl(sys.argv[2], sys.argv[2])
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path, help="a new private evidence directory")
    parser.add_argument("--core", type=Path, help="override the locked Cargo checkout for a local family run")
    parser.add_argument("--mode", choices=["terminal", "block", "chat", "unified"], default="block")
    parser.add_argument("--wayland-keyboard", type=lambda p: Path(p).resolve(strict=True))
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--wayland-ime", type=lambda p: Path(p).resolve(strict=True))
    selection.add_argument("--suite", choices=["functions", "system", "plain_release", "paste",
                                                "paste-refusal", "layout"])
    options = parser.parse_args()
    if options.wayland_ime and not options.wayland_keyboard:
        parser.error("--wayland-ime requires --wayland-keyboard")
    if options.suite == "layout" and options.wayland_keyboard:
        parser.error("layout requires X11")
    with tempfile.TemporaryDirectory(prefix="aether-keys-", dir="/tmp") as scratch:
        run(options, Path(scratch))
