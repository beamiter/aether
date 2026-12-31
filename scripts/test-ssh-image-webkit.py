#!/usr/bin/env python3
"""Drive Aether's Ctrl+V through a real display and two private OpenSSH servers.

Only the remote Codex TUI is a fixture. Run X11 under a private xvfb-run.
Wayland uses the shared harness's private Sway compositor with XWayland off.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import runpy
import select
import shlex
import stat
import subprocess
import sys
import time
import tty

SCRIPT = Path(__file__).resolve()
IMAGE = re.compile(r"/tmp/jterm-codex-[a-f0-9]{32}/image\.png")


def gate(owned):
    """sshd ForceCommand. Forward normal sessions unchanged and gate the real receiver."""
    command = os.environ["SSH_ORIGINAL_COMMAND"]
    if "jterm-image-ok" not in command:
        os.execl("/bin/sh", "sh", "-c", command)
    paths = set(IMAGE.findall(command))
    if len(paths) != 1:
        raise RuntimeError("unexpected SSH receiver")
    path = Path(paths.pop())
    if os.path.lexists(path.parent):
        raise RuntimeError("receiver directory already exists")
    case = owned / (owned / "case").read_text()
    with case.with_suffix(".gate").open("x") as receipt:
        receipt.write(json.dumps([os.environ["SSH_CONNECTION"], str(path)]))
    deadline = time.monotonic() + 15
    while not case.with_suffix(".go").exists():
        if time.monotonic() > deadline or not owned.exists():
            raise RuntimeError("test did not release the SSH receiver")
        time.sleep(.01)
    # Deliberately shorten only this receiver's stdin. Preserve its real exit
    # code, stdout and remote cleanup behavior, including on the failure path.
    data = None
    if case.name == "short":
        data = sys.stdin.buffer.read(8192)
        if data != case.with_suffix(".png").read_bytes():
            raise RuntimeError("incorrect image at SSH receiver")
        data = data[:-1]
    code = subprocess.run(["/bin/sh", "-c", command], input=data, timeout=5).returncode
    case.with_suffix(".exit").write_text(str(code))
    return code


def tui(prefix, color):
    """Raw foreground process. Never interpret received bytes as a shell command."""
    def screen(tag):
        os.write(1, b"\x1b[?1049h\x1b[?2004h\x1b]7501;state=idle:app=codex\x07"
                 + f"\x1b[H\x1b[48;2;17;33;{tag}m    \x1b[0m".encode())

    tty.setraw(0)
    with prefix.with_suffix(".wire").open("xb", buffering=0) as wire:
        screen(color)
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline and prefix.parent.exists():
            if prefix.with_suffix(".rotate").exists():
                prefix.with_suffix(".rotate").unlink()
                os.write(1, b"\x1b[?1049l")
                screen(color + 1)
            if select.select([0], [], [], .02)[0]:
                data = os.read(0, 8192)
                if not data:
                    break
                wire.write(data)


def check_image(path, data):
    for node, kind, mode in [(path.parent, stat.S_ISDIR, 0o700), (path, stat.S_ISREG, 0o600)]:
        info = node.lstat()
        assert kind(info.st_mode) and stat.S_IMODE(info.st_mode) == mode and info.st_uid == os.getuid()
    assert path.read_bytes() == data


@contextlib.contextmanager
def clipboard(env, wayland, data):
    write = (["wl-copy", "--foreground", "--type", "image/png"] if wayland else
             ["xclip", "-selection", "clipboard", "-t", "image/png", "-quiet"])
    read = (["wl-paste", "--no-newline", "--type", "image/png"] if wayland else
            ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"])
    child = subprocess.Popen(write, stdin=subprocess.PIPE, env=env, start_new_session=True)
    try:
        with child.stdin:
            child.stdin.write(data)
        wait(lambda: subprocess.run(read, env=env, capture_output=True, timeout=3).stdout == data,
             "native PNG clipboard did not become readable")
        yield
    finally:
        shared["native"]["stop_driver"](child)


def exercise(driver, owned, backend):
    env = os.environ.copy()
    wayland = backend == "wayland"
    if wayland:
        env.pop("DISPLAY", None)
        runtime = owned / "runtime"
        env.update(XDG_RUNTIME_DIR=str(runtime),
                   WAYLAND_DISPLAY=next(p.name for p in runtime.glob("wayland-*") if p.is_socket()))
    else:
        env.pop("WAYLAND_DISPLAY", None)
        window = shared["x11_folder_window"]("Aether")
        subprocess.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=4)

    def keys(*names):
        if wayland:
            command = ["wtype"]
            for name in names:
                command += ["-M", "ctrl", "-k", "v", "-m", "ctrl"] if name == "ctrl+v" else ["-k", name]
        else:
            command = ["xdotool", "key", *names]
        subprocess.run(command, env=env, check=True, timeout=5)

    def ready(label, tag):
        return driver.execute("""
            const canvas = document.querySelector('main canvas');
            return document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent === arguments[0]
                && !document.querySelector('#input').disabled
                && (!arguments[1] || Array.from(canvas.getContext('2d').getImageData(2,2,1,1).data)
                    .join(',') === '17,33,' + arguments[1] + ',255');
        """, [label, tag])

    ports = [re.search(r"^Port (\d+)$", (owned / config).read_text(), re.M)[1]
             for config in ["sshd.conf", "sshd-two.conf"]]
    assert ports[0] != ports[1]
    # Without the explicit port the second address would reach the first daemon.
    labels = ["aether-qa", f"ssh://aether-qa:{ports[1]}"]
    wires = [owned / "first.wire", owned / "second.wire"]
    expected = [b"", b""]
    driver.type("#open", "\ue007")
    wait(lambda: driver.execute(shared["native"]["READ"])["writable"], "initial local terminal")
    for i, label in enumerate(labels):
        wait(lambda: driver.execute("return !document.querySelector('#new-ssh-tab').disabled"), "SSH tab available")
        driver.type("#new-ssh-tab", "\ue007")
        driver.clear("#ssh-terminal-host")
        driver.type("#ssh-terminal-host", label)
        driver.type("#open-ssh", "\ue007")
        wait(lambda: ready(label, None), "opened " + label)
        command = shlex.join(["exec", "/usr/bin/python3", "-B", str(SCRIPT),
                              "--tui", str(wires[i].with_suffix("")), str(50 + i)])
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: ready(label, 50 + i), "remote TUI initial paint " + label)

    catalog = owned / "data" / "local.jterm.frame-lab" / "ssh-terminals" / "sessions.json"
    shells = json.loads(catalog.read_text())["shells"]
    assert len(shells) == 2 and {s["destination"] for s in shells} == set(labels)
    assert {s["target"]["epoch"] for s in shells} == {1}
    assert len({s["target"]["session"] for s in shells}) == 2

    def activate(i):
        selector = wait(lambda: driver.execute("""
            const tab = [...document.querySelectorAll('#ssh-view-tab-list button')]
                .find(t => t.textContent === arguments[0] && !t.disabled);
            return tab && '#ssh-view-tab-list [data-ssh-view="' + tab.dataset.sshView + '"]';
        """, [labels[i]]), "SSH view ready to reactivate")
        driver.type(selector, "\ue007")
        wait(lambda: ready(labels[i], 50 + i), "remote TUI restored")
        driver.execute("document.querySelector('#ime-input').focus()")
        wait(lambda: driver.execute("return document.hasFocus() && document.activeElement.id==='ime-input'"),
             "native terminal focus")

    def exact():
        actual = [p.read_bytes() for p in wires]
        assert actual == expected, ("unexpected bytes on owned PTYs", [s[:128] for s in actual], expected)

    def trial(i, name, width):
        case = owned / name
        png = case.with_suffix(".png")
        shared["write_preview_png"](png, width, 3)
        data = png.read_bytes()
        (owned / "case").write_text(name)
        failed = name in ("rotate", "short")
        with clipboard(env, wayland, data):
            keys("a", "ctrl+v")
            expected[i] += b"a"
            marker = case.with_suffix(".gate")
            receipt = wait(lambda: marker.exists() and marker.read_text(), "OpenSSH receiver barrier " + name)
            connection, filename = json.loads(receipt)
            path = Path(filename)
            assert IMAGE.fullmatch(filename) and connection.split()[2:] == ["127.0.0.1", ports[i]]
            wait(lambda: wires[i].read_bytes() == expected[i], "keyboard prefix before receiver release")
            # Observe a real keydown, so a dropped Return cannot make cancellation pass.
            driver.execute("""
                const input = document.querySelector('#ime-input');
                window.sawReturn = false;
                input.addEventListener('keydown', function observe(event) {
                    if (event.isTrusted && event.key === 'Enter') {
                        window.sawReturn = true;
                        input.removeEventListener('keydown', observe, true);
                    }
                }, true);
            """)
            keys(*(["Return"] if failed else ["z", "Return"]))
            wait(lambda: driver.execute("return window.sawReturn"), "physical Return while upload blocked")
            if name == "rotate":
                wires[i].with_suffix(".rotate").touch()
                wait(lambda: ready(labels[i], 51 + i), "replacement alternate screen with identical modes")
            exact()
            status = case.with_suffix(".exit")
            case.with_suffix(".go").touch()
            try:
                wait(lambda: status.exists() and status.read_text(), "real SSH receiver exit")
                if name == "short":
                    assert status.read_text() == "1" and not os.path.lexists(path.parent)
                else:
                    assert status.read_text() == "0"
                    check_image(path, data)
                if not failed:
                    expected[i] += b"\x1b[200~" + filename.encode() + b"\x1b[201~z\r"
                # A fresh key after the queued Return fences the entire FIFO.
                keys("k")
                expected[i] += b"k"
                wait(lambda: wires[i].read_bytes().endswith(b"k"), "input resumed after " + name)
                exact()
            finally:
                # Only touch this fixture's successful, verified private upload.
                if status.exists() and status.read_text() == "0" and os.path.lexists(path.parent):
                    check_image(path, data)
                    path.unlink()
                    path.parent.rmdir()
                    assert not os.path.lexists(path.parent)

    activate(0)
    trial(0, "one", 2)
    activate(1)
    trial(1, "two", 3)
    trial(1, "short", 4)
    trial(1, "rotate", 5)
    print(json.dumps({"case": "AETHER.SSH.IMAGE.NATIVE", "backend": backend, "result": "passed",
                      "server_ports": ports, "pty_bytes": list(map(len, expected)),
                      "checks": ["isolated PTYs", "bracketed paste before typing and Return",
                                 "screen generation changed", "short upload rolled back",
                                 "private image bytes and fixture cleanup"]}), flush=True)


if __name__ == "__main__" and sys.argv[1:2] == ["--gate"]:
    sys.exit(gate(Path(sys.argv[2])))
if __name__ == "__main__" and sys.argv[1:2] == ["--tui"]:
    sys.exit(tui(Path(sys.argv[2]), int(sys.argv[3])))

shared = runpy.run_path(str(SCRIPT.with_name("test-remote-project-webkit.py")))
wait = shared["wait"]
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--runner-ssh-config", action="store_true")
    args = parser.parse_args()
    if not __debug__:
        parser.error("run without Python optimization to enable all assertions")
    shared["exercise"](args.aether.resolve(strict=True), args.helper.resolve(strict=True), args.backend,
                       args.compositor_libraries, use_runner_config=args.runner_ssh_config,
                       terminal_flow=lambda driver, owned: exercise(driver, owned, args.backend), ssh_gate=SCRIPT)
