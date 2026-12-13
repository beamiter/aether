#!/usr/bin/env python3
"""Measure input-to-pixel or scrolling-output roundtrips in a real 120x40 PTY.

Run once per binary in a fresh authenticated Xvfb with no window manager.
No native commands or terminal output are synthesized by a WebDriver.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import runpy
import shlex
import subprocess
import sys
import tempfile
import time


HERE = Path(__file__).resolve().parent
FONT = "DejaVu Sans Mono"
FONT_SIZE = 14
SCROLLBACK = 5000


def dsr_child(probe, root, app, samples, sha, rss_scope):
    """Run the pinned foreground probe after the same grid handshake as the pixel witness."""
    root = Path(root)
    runpy.run_path(probe)["await_geometry_ready"](root / "grid")
    pid = (root / "desktop.pid").read_text().strip()
    baseline = str(Path(probe).with_name("terminal-baseline.py"))
    sys.argv = [baseline, "--host", app, "--host-pid", pid, "--binary-sha256", sha,
                "--rss-scope", rss_scope, "--samples", samples, "--output", str(root / "result.json")]
    try:
        runpy.run_path(baseline, run_name="__main__")
    finally:
        (root / "dsr-complete").touch()


def launcher(options, binary, root, probe, sha):
    app, samples = options.app, options.samples
    witness = root / "grid"
    witness.mkdir()
    script = root / "fixture"
    if options.workload == "dsr":
        command = [sys.executable, "-B", str(Path(__file__).resolve()), "--dsr-child",
                   str(probe), str(root), app, str(samples), sha, options.rss_scope]
    else:
        command = [sys.executable, "-B", str(probe), "witness", str(witness),
                   "--samples", str(samples), "--stage-timing", "--await-geometry"]
    script.write_text("#!/bin/sh\nexec " + shlex.join(command) + "\n")
    script.chmod(0o700)
    config = root / "XDG_CONFIG_HOME" / app / "config.toml"
    if app == "aether":
        if options.matched_profile:
            config.parent.mkdir()
            preferences = dict(font_family=FONT, font_size=FONT_SIZE, scrollback_rows=SCROLLBACK)
            config.with_name("appearance.json").write_text(json.dumps(
                dict(theme="aether-default", preferences=preferences)))
        return [binary, "--no-restore", "--execute", script]
    # Match the native keyboard fixture's direct-PTY launch conventions.
    config.parent.mkdir()
    if app in ("anvil", "forge"):
        settings = 'shell="/bin/sh"\n'
        if options.matched_profile:
            settings += f'font="{FONT} {FONT_SIZE}px"\nscrollback={SCROLLBACK}\n'
        args = [binary, "--no-restore", "--mode", "block", "--execute", script]
    else:
        settings = f"shell={json.dumps(str(script))}\nrestore_session=false\n"
        if options.matched_profile:
            settings += f'font_family="{FONT}"\nfont_size={FONT_SIZE}.0\nscrollback_lines={SCROLLBACK}\n'
        if app == "ember":
            settings += 'app_renderer="glow"\n'
        args = [binary]
    config.write_text(settings + 'terminal_mode="block"\neva_companion_enabled=false\nascii_organism_enabled=false\n')
    return args


def calibrate(process, window, xdo, root):
    """Wait for the PTY itself to confirm geometry before an input is injected."""
    deadline = time.monotonic() + 30
    sizes = []
    grid = root / "grid/pixel-grid"
    while time.monotonic() < deadline and process.poll() is None:
        if not grid.exists():
            time.sleep(.08)
            continue
        columns, rows = json.loads(grid.read_text())
        bounds = dict(line.split("=", 1) for line in
                      xdo("getwindowgeometry", "--shell", window).splitlines() if "=" in line)
        width, height = int(bounds["WIDTH"]), int(bounds["HEIGHT"])
        sizes.append([width, height, columns, rows])
        if (columns, rows) == (120, 40):
            time.sleep(.4)
            if json.loads(grid.read_text()) == [120, 40]:
                xdo("windowfocus", "--sync", window)
                (root / "sizes.json").write_text(json.dumps(sizes) + "\n")
                (root / "grid/pixel-begin").touch()
                return
            continue
        dx, dy = 120 - columns, 40 - rows
        width += dx * (1 if abs(dx) <= 1 else 8)
        height += dy * (2 if abs(dy) <= 1 else 16)
        width, height = min(2499, max(400, width)), min(1549, max(320, height))
        if (width, height) == (int(bounds["WIDTH"]), int(bounds["HEIGHT"])):
            time.sleep(.25)
            continue
        xdo("windowsize", "--sync", window, str(width), str(height))
        time.sleep(.24)
        # A window resize can reach the X server long before WebKit has
        # acknowledged a new grid. Never apply a large correction twice to
        # a stale size. Small final nudges can legitimately stay in one cell.
        if abs(dx) > 2 or abs(dy) > 2:
            until = min(deadline, time.monotonic() + 2)
            while time.monotonic() < until and json.loads(grid.read_text()) == [columns, rows]:
                time.sleep(.05)
    raise RuntimeError(f"could not stabilize the 120x40 PTY, last observations {sizes[-3:]}")


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(4)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(4)


def run(options):
    os.umask(0o077)
    if not os.environ.get("DISPLAY") or not os.environ.get("XAUTHORITY"):
        raise RuntimeError("run in a private authenticated Xvfb and D-Bus session")
    core = options.core or runpy.run_path(str(HERE / "test-native-keyboard.py"))["locked_core"]()
    core = core.resolve(strict=True)
    family = runpy.run_path(str(core / "tests/terminal-family/native_keyboard.py"))
    wait_for, digest = family["wait_for"], family["digest"]
    probe = core / "scripts/terminal-performance/terminal-key-to-pixel.py"
    binary = options.binary.resolve(strict=True)
    sha = digest(binary)
    root = options.output.resolve()
    root.mkdir(mode=0o700)
    env = {key: os.environ[key] for key in ("DISPLAY", "PATH", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")}
    env.update(LANG="C.UTF-8", SHELL="/bin/sh", GDK_BACKEND="x11", GSK_RENDERER="cairo",
               GTK_A11Y="none", GSETTINGS_BACKEND="memory", GIO_USE_VFS="local",
               WINIT_UNIX_BACKEND="x11", ICED_BACKEND="tiny-skia", LIBGL_ALWAYS_SOFTWARE="1",
               LP_NUM_THREADS="2", WEBKIT_DISABLE_DMABUF_RENDERER="1", AETHER_AGENT_WORKSPACE="0")

    def xdo(*args, check=True):
        return subprocess.run(["xdotool", *args], env=env, text=True, timeout=5,
                              capture_output=True, check=check).stdout.strip()

    with tempfile.TemporaryDirectory(prefix="ae-pixel-", dir="/tmp") as tmp, contextlib.ExitStack() as cleanup:
        env["JTERM_WORKSPACE_STATE_DIR"] = tmp
        for key in ("HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"):
            directory = (Path(tmp) if key == "XDG_RUNTIME_DIR" else root) / key
            directory.mkdir()
            env[key] = str(directory)

        def spawn(name, argv):
            with (root / (name + ".log")).open("wb") as log:
                child = subprocess.Popen(argv, cwd=root, env=env, start_new_session=True,
                                         stdin=subprocess.DEVNULL, stderr=log, stdout=log)
            cleanup.callback(stop, child)
            return child

        command = launcher(options, binary, root, probe, sha)
        host = spawn("host", [binary, "--jterm-session-host"])
        wait_for(host, "private host", (Path(tmp) / "run/host.sock").is_socket)
        gui = spawn("gui", command)
        (root / "desktop.pid").write_text(f"{gui.pid}\n")
        windows = wait_for(gui, "native window", lambda: xdo(
            "search", "--onlyvisible", "--pid", str(gui.pid), check=False).splitlines())
        window = windows[-1]
        if xdo("getwindowpid", window) != str(gui.pid):
            raise RuntimeError("the measured window belongs to a different process")
        xdo("windowfocus", "--sync", window)
        calibrate(gui, window, xdo, root)
        result = root / "result.json"
        timeout = 60 + 2 * options.samples
        if options.workload == "dsr":
            wait_for(gui, "DSR probe", (root / "dsr-complete").is_file, timeout=timeout)
            report = json.loads(result.read_text())
            if report["status"] != "ok":
                raise RuntimeError(report["error"])
            grid = [report["columns"], report["rows"]]
            count = len(report["samples"])
            if report["host"]["pid"] != gui.pid or report["host"]["executable_sha256"] != sha:
                raise RuntimeError("unexpected DSR desktop process")
            fields = ("rss_scope", "barrier_median_ms", "barrier_p95_ms", "barrier_p99_ms", "throughput_mib_s",
                      "host_cpu_ms", "rss_sampled_max_kib")
        else:
            wait_for(gui, "foreground PTY", (root / "grid/pixel-ready").is_file)
            subprocess.run([sys.executable, "-B", str(probe), "measure", str(root / "grid"),
                            "--samples", str(options.samples), "--stage-timing", "--window-id", window,
                            "--host-pid", str(gui.pid), "--binary-sha256", sha, "--output", str(result)],
                           env=env, cwd=root, check=True, timeout=timeout)
            report = json.loads(result.read_text())
            grid, count = report["actual_grid"], len(report["elapsed_ns"])
            fields = ("median_ms", "p95_ms", "p99_ms")
        if (report["status"] != "ok" or count != options.samples
                or grid != [120, 40] or digest(binary) != sha or host.poll() is not None):
            raise RuntimeError("incomplete or changed measurement")
        summary = dict(app=options.app, samples=options.samples, binary_sha256=sha,
                       probe_sha256=report["script_sha256"], harness_sha256=digest(Path(__file__)),
                       workload=options.workload, **{key: report[key] for key in fields})
        if options.matched_profile:
            summary["requested_profile"] = dict(font_family=FONT, font_size=FONT_SIZE, scrollback_rows=SCROLLBACK)
        (root / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
        print(json.dumps(summary))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--dsr-child"]:
        dsr_child(*sys.argv[2:])
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=("aether", "anvil", "ember", "forge", "frost"))
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path, help="a new private evidence directory")
    parser.add_argument("--samples", type=int, default=100)
    parser.add_argument("--workload", choices=("pixel", "dsr"), default="pixel",
                        help="pixel for input, dsr for in-terminal scrolling-output barriers")
    parser.add_argument("--rss-scope", choices=("single-process", "process-tree"), default="single-process",
                        help="RSS scope of the DSR probe. Tree census changes inter-batch timing.")
    parser.add_argument("--matched-profile", action="store_true",
                        help="request DejaVu Sans Mono 14 and 5000 history rows on all hosts (always on for DSR)")
    parser.add_argument("--core", type=Path, help="override the locked family fixture checkout")
    args = parser.parse_args()
    args.matched_profile |= args.workload == "dsr"
    if args.workload != "dsr" and args.rss_scope != "single-process":
        parser.error("--rss-scope process-tree requires --workload dsr")
    minimum = 20 if args.workload == "dsr" else 1
    if not minimum <= args.samples <= 1000:
        parser.error(f"--samples must be between {minimum} and 1000")
    run(args)
