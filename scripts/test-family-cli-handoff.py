#!/usr/bin/env python3
"""Exercise all ordered terminal pairs and Aether's actual Workspace GUI on five hosts.

Every provider in this test is a temporary, local echo fixture. No account or
pre-existing workspace state is used. Run on a private X11 display or pass
--backend wayland to start a headless Sway. Put WebKitWebDriver on PATH.
"""
import argparse
import contextlib
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pty
import runpy
import select
import shutil
import socket
import struct
import subprocess
import tempfile
import termios
import time

NATIVE = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
APPS = ("aether", "anvil", "ember", "forge", "frost")
wait_for = NATIVE["wait_for"]
birth = NATIVE["birth"]


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


class Client:
    """One real embedded terminal client with a dedicated outer PTY."""

    def __init__(self, cleanup, binary, env, cwd, option, argument):
        self.master, slave = pty.openpty()
        cleanup.callback(os.close, self.master)
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 132, 0, 0))
            self.process = subprocess.Popen(
                [binary, option, argument], env=env, cwd=cwd,
                stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
            )
        finally:
            os.close(slave)
        cleanup.callback(self.stop)
        self.output = bytearray()

    def stop(self):
        if self.process.poll() is None:
            NATIVE["stop_driver"](self.process)

    def send(self, data):
        assert self.process.poll() is None
        assert os.write(self.master, data) == len(data)

    def see(self, text):
        until = time.monotonic() + 10
        while text.encode() not in self.output:
            if time.monotonic() >= until:
                break
            if not select.select([self.master], [], [], .1)[0]:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not chunk:
                break
            self.output.extend(chunk)
            assert len(self.output) <= 1024 * 1024
        if text.encode() not in self.output:
            raise AssertionError(f"Missing fixture output {text!r}, tail {self.output[-200:]!r}")

    def exited(self, expected):
        actual = self.process.wait(timeout=8)
        assert actual == expected, (actual, expected, self.output[-200:])


def start_wayland(cleanup, root, env):
    config = root / "sway.conf"
    config.write_text("xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n")
    runtime = Path(env["XDG_RUNTIME_DIR"])
    with (root / "sway.log").open("wb") as log:
        compositor = subprocess.Popen(
            [shutil.which("sway"), "--unsupported-gpu", "-c", config], cwd=root,
            env=dict(env, WLR_BACKENDS="headless", WLR_RENDERER="pixman", WLR_LIBINPUT_NO_DEVICES="1"),
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )
    cleanup.callback(NATIVE["stop_driver"], compositor)

    def display():
        if compositor.poll() is not None:
            raise RuntimeError((root / "sway.log").read_text(errors="replace"))
        return next((entry.name for entry in runtime.glob("wayland-*") if entry.is_socket()), None)

    env["WAYLAND_DISPLAY"] = wait_for(display, "Private Wayland compositor did not start")


def desktop(cleanup, root, env, binary):
    with socket.socket() as slot:
        slot.bind(("127.0.0.1", 0))
        port = slot.getsockname()[1]
    driver = NATIVE["Driver"](port)
    service = subprocess.Popen(
        [shutil.which("WebKitWebDriver"), "--host=127.0.0.1", f"--port={port}"],
        env=env, cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, start_new_session=True,
    )
    cleanup.callback(NATIVE["stop_driver"], service)

    def ready():
        assert service.poll() is None
        try:
            return driver.request("GET", "/status", timeout=1).get("ready")
        except OSError:
            return False

    wait_for(ready, "WebKitWebDriver did not start")
    cleanup.callback(driver.close)
    driver.open(binary, fit=True)
    driver.click("#agent-workspace > summary")
    wait_for(lambda: driver.execute("return document.querySelector('#workspace-conversation').options.length === 2"),
             "Aether did not distinguish the two CLI profiles")
    return driver


def exercise(order, binaries, backend, root, cleanup):
    launch = root / "bin"
    launch.mkdir(mode=0o700)
    env = dict(HOME=str(root), PATH=f"{launch}:/usr/bin:/bin", LC_ALL="C.UTF-8",
               SHELL="/bin/sh", GDK_BACKEND=backend, LIBGL_ALWAYS_SOFTWARE="1",
               WEBKIT_DISABLE_DMABUF_RENDERER="1", TAURI_WEBVIEW_AUTOMATION="true",
               AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", EVA_COMPANION_MODE="off")
    for key in ["DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"]:
        if key in os.environ:
            env[key] = os.environ[key]
    for key in ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR"]:
        directory = root / key
        directory.mkdir(mode=0o700)
        env[key] = str(directory)
    if backend == "wayland":
        env.pop("DISPLAY", None)
        env.pop("XAUTHORITY", None)
        start_wayland(cleanup, root, env)
    transcripts = NATIVE["prepare_workspace"](root, env, launch)
    original_files = {file: file.read_bytes() for file in transcripts.values()}
    profile = env["CODEX_HOME"]
    provider_trace = Path(env["AETHER_WORKSPACE_TRACE"])
    received = Path(env["AETHER_WORKSPACE_INPUT"])
    endpoint = Path(env["JTERM_WORKSPACE_STATE_DIR"]) / "run/host.sock"
    host = subprocess.Popen(
        [binaries[order[0]], "--jterm-session-host"], env=env, cwd=root, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )
    cleanup.callback(NATIVE["stop_driver"], host)
    wait_for(endpoint.is_socket, f"{order[0]} host socket unavailable")
    assert Path(f"/proc/{host.pid}/exe").samefile(binaries[order[0]])
    driver = desktop(cleanup, root, env, binaries["aether"])

    def command(kind, values=None):
        reply = NATIVE["workspace_command"](endpoint, kind, values)
        assert "Ok" in reply, reply
        return reply["Ok"]

    rows = command("Refresh")["Catalog"]["rows"]
    assert len(rows) == 2 and not provider_trace.exists()
    assert len({row["title"] for row in rows}) == 1
    row, = [item for item in rows if json.loads(item["id"].removeprefix("jterm:cli:v1:"))[2:] == [
        profile, NATIVE["WORKSPACE_ID"]]]
    identity = row["id"]
    descriptor = dict(row=row, native_id=NATIVE["WORKSPACE_ID"], provider="codex",
                      provider_home=profile, source=str(transcripts[profile]), cwd=row["cwd"], cols=132, rows=32)
    writer = Client(cleanup, binaries[order[0]], env, root, "--jterm-session-attach", json.dumps(descriptor))
    writer.see("WORKSPACE_READY")

    def runtime():
        return command("Runtime", {"id": identity})["Runtime"]["snapshot"]

    first = runtime()
    assert first["state"] == "Attached"
    epoch = first["epoch"]
    pid = first["pid"]
    started = birth(pid)
    assert started and first["id"] == identity and epoch
    starts = provider_trace.read_text().splitlines()
    assert len(starts) == 1 and starts[0].split("|") == [str(pid), profile, row["cwd"], NATIVE["WORKSPACE_ID"]]

    def continuous(state):
        current = runtime()
        assert (current["id"], current["epoch"], current["pid"], birth(pid)) == (identity, epoch, pid, started)
        assert provider_trace.read_text().splitlines() == starts
        return current["state"] == state

    def resume(name):
        return Client(cleanup, binaries[name], env, root, "--jterm-reattach", epoch)

    sent = []
    transitions = []
    for source, target in zip(order, order[1:] + order[:1]):
        line = f"from-{source}-to-{target}"
        sent.append(line)
        writer.send((line + "\n").encode())
        marker = "WORKSPACE_REPLY:" + line
        writer.see(marker)
        duplicate = resume(target)
        duplicate.see("attached to another terminal")
        duplicate.exited(1)
        assert continuous("Attached")
        writer.send(b"\x1d")
        writer.exited(0)
        wait_for(lambda: continuous("Running"), f"{source} did not detach")
        listed = subprocess.run([binaries[target], "--jterm-live-sessions"], env=env, cwd=root,
                                capture_output=True, check=True, timeout=8)
        entry, = json.loads(listed.stdout)
        assert (entry["id"], entry["epoch"], entry["state"]) == (identity, epoch, "Running")
        writer = resume(target)
        writer.see(marker)
        assert continuous("Attached")
        transitions.append([source, target])

    writer.send(b"\x1d")
    writer.exited(0)
    wait_for(lambda: continuous("Running"), "the last CLI client did not release its writer")
    driver.click("#workspace-refresh")
    wait_for(lambda: driver.execute("return !document.querySelector('#workspace-refresh').disabled"),
             "Aether could not refresh the CLI catalog")
    choices = driver.execute("return Array.from(document.querySelector('#workspace-conversation').options, o=>o.value)")
    driver.click(f"#workspace-conversation option:nth-child({choices.index(identity) + 1})")
    assert driver.execute("return document.querySelector('#workspace-conversation').value") == identity
    driver.click("#workspace-attach")
    wait_for(lambda: driver.execute("return !document.querySelector('#workspace-input').disabled"),
             "Aether GUI did not attach to the same runtime")
    assert continuous("Attached")
    driver.click("#workspace-copy-visible")
    visible = driver.execute("return document.querySelector('#workspace-output').value")
    assert all(f"WORKSPACE_REPLY:{line}" in visible for line in sent)
    driver.type("#workspace-input", "from-aether-gui\ue007")
    sent.append("from-aether-gui")
    wait_for(lambda: received.read_text().splitlines() == sent, "the native GUI lost or duplicated input")
    driver.click("#workspace-detach")
    wait_for(lambda: continuous("Running"), "Aether GUI did not detach")
    last = resume(order[1])
    last.see("WORKSPACE_REPLY:from-aether-gui")
    last.send(b"exit-fixture\n")
    last.see("WORKSPACE_LAST_OUTPUT")
    last.exited(7)
    wait_for(lambda: runtime()["state"] == "Exited" and birth(pid) != started, "provider did not exit")
    assert runtime()["exit_code"] == 7
    stale = resume(order[2])
    stale.see("No live provider terminal matches this runtime epoch")
    stale.exited(1)
    assert received.read_text().splitlines() == sent + ["exit-fixture"]
    assert provider_trace.read_text().splitlines() == starts
    assert all(file.read_bytes() == data for file, data in original_files.items())
    assert host.poll() is None
    return dict(host=order[0], cli_transfers=transitions, rejected_writers=len(transitions),
                aether_gui_roundtrip=True, same_pid_birth_and_epoch=True, starts=len(starts),
                input_lines=len(sent) + 1, exit_code=7, rejected_stale_reattach=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in APPS:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    binaries = {name: getattr(args, name).resolve(strict=True) for name in APPS}
    digests = {name: checksum(path) for name, path in binaries.items()}
    assert len(set(digests.values())) == len(APPS)
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    report = dict(passed=False, backend=args.backend, sha256=digests, runs=[])
    try:
        # Four step sizes on five positions cover every directed pair.
        # Rotate the starting point to exercise all five embedded hosts too.
        for first, step in enumerate([1, 2, 3, 4, 1]):
            order = [APPS[(first + i * step) % len(APPS)] for i in range(len(APPS))]
            print("Host", order[0], flush=True)
            with tempfile.TemporaryDirectory(prefix="ae-live-", dir="/tmp") as tmp, contextlib.ExitStack() as cleanup:
                report["runs"].append(exercise(order, binaries, args.backend, Path(tmp), cleanup))
        edges = {tuple(edge) for run in report["runs"] for edge in run["cli_transfers"]}
        assert edges == {(a, b) for a in APPS for b in APPS if a != b}
        assert digests == {name: checksum(path) for name, path in binaries.items()}
        report.update(passed=True, ordered_pairs=len(edges))
        print(json.dumps({"passed": True, "ordered_pairs": len(edges), "hosts": len(APPS)}))
    finally:
        (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
