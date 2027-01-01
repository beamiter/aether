#!/usr/bin/env python3
"""Native OSC52 consent, exact clipboard bytes, focus and owner boundaries."""

import argparse
import base64
import textwrap
import time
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


def confirm_native_focus(title, focused_title, request_focus):
    try:
        if focused_title() == title:
            return True
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        # A fresh X11 display may have no focus owner to query yet.
        pass
    try:
        request_focus(title)
        return focused_title() == title
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, IndexError):
        return False


def settle_competing_window(focus, native_focused_title, driver, wait):
    # The second GTK window is mapped asynchronously. If it steals focus
    # halfway through the settings dialog, the next click may only focus
    # the window. Observe the new window first, then re-establish both
    # native and document focus before changing either permission.
    focus("OSC52 Other")
    wait(lambda: native_focused_title() == "OSC52 Other",
         "competing clipboard window did not acquire native focus")
    focus("Aether")
    wait(lambda: native_focused_title() == "Aether"
         and driver.execute("return document.hasFocus() && !document.hidden;"),
         "clipboard settings require native and WebKit focus")


def enter_fixture_command(driver, state, text):
    # Tiling the other GTK window can change the drawer layout after Sway
    # and WebKit agree on focus. Never replay Send or append to a partial draft.
    owner = state()["current_tab"]
    require(owner, "clipboard fixture has no selected terminal")

    def ready():
        current = state()
        require(current["current_tab"] == owner, "clipboard fixture terminal changed")
        require(not current["draft"], "clipboard fixture input is not empty")
        return current["writable"]

    F["wait_for"](ready, "clipboard fixture input did not become writable", timeout=3)
    try:
        driver.type("#input", text)
    except F["ProtocolError"] as error:
        if error.error != "element not interactable":
            raise
        # Reopen the real control through the driver's normal panel handling.
        F["wait_for"](ready, "clipboard fixture input lost its writer", timeout=3)
        driver.click("#input")
        F["wait_for"](
            lambda: ready() and driver.execute("return document.activeElement === document.querySelector('#input')"),
            "clipboard fixture input did not regain focus", timeout=3,
        )
        driver.type("#input", text)
    current = state()
    require(current["current_tab"] == owner and current["draft"] == text,
            "clipboard fixture command or owner changed before Send")
    driver.click("#send")


CLIPBOARD_DIAGNOSTICS = """
if (!window.clipboardFixtureDiagnostics) {
  const original = window.fetch.bind(window);
  const diagnostic = {started: 0, completed: 0, failed: 0, recent: []};
  window.clipboardFixtureDiagnostics = diagnostic;
  window.fetch = function(url, options) {
    if (!String(url).endsWith('/tick_terminal_clipboard')) return original(url, options);
    let args;
    try { args = JSON.parse(options.body); } catch { return original(url, options); }
    const entry = {
      sequence: args.sequence,
      write: args.enabled === true,
      read: args.readEnabled === true,
      refresh: args.refresh === true,
      owner_present: args.owner != null,
      ssh: typeof args.sshView === 'string',
      document_focused: document.hasFocus(),
      document_hidden: document.hidden,
      outcome: 'pending',
    };
    diagnostic.started++;
    diagnostic.recent.push(entry);
    if (diagnostic.recent.length > 64) diagnostic.recent.shift();
    return original(url, options).then(response => {
      const clone = response.clone();
      clone.text().then(text => {
        diagnostic.completed++;
        entry.outcome = response.headers.get('Tauri-Response') !== 'ok' ? 'error'
          : text === 'true' ? 'effect_applied' : 'no_effect';
        if (entry.outcome === 'error') diagnostic.failed++;
      }, () => { diagnostic.failed++; entry.outcome = 'response_unreadable'; });
      return response;
    }, error => {
      diagnostic.failed++;
      entry.outcome = 'transport_error';
      throw error;
    });
  };
}
return true;
"""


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
            "web/terminal-clipboard.js",
            "src-tauri/src/terminal_clipboard.rs",
            "scripts/test-two-local-webkit.py",
            "scripts/test-terminal-clipboard-webkit.py",
        ]
    }
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=False)
    ssh = args.ssh_destination is not None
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
        if ssh:
            env["AETHER_SSH_TERMINAL_HELPER"] = str(args.ssh_helper)
            env["AETHER_SSH_TERMINAL_SOCKET"] = str(args.ssh_socket)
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
        if args.backend == "wayland":
            env["SWAYSOCK"] = next(
                Path(env["XDG_RUNTIME_DIR"]).glob("sway-ipc.*.sock")
            ).as_posix()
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
            if ssh:
                return driver.execute("""
                    const state = (() => { %s })();
                    const tabs = [...document.querySelectorAll('#ssh-view-tab-list button[data-ssh-view]')];
                    state.tabs = tabs.map(tab => tab.dataset.sshView);
                    state.current_tab = tabs.find(tab => tab.hasAttribute('aria-current'))?.dataset.sshView || null;
                    return state;
                """ % F["READ"])
            return driver.execute(F["READ"])

        def open_shell(second=False):
            if not ssh:
                driver.click("#new-local-tab" if second else "#open")
                return
            driver.click("#new-ssh-tab" if second else "#show-ssh-connection")
            driver.clear("#ssh-terminal-host")
            driver.type("#ssh-terminal-host", args.ssh_destination)
            driver.type("#open-ssh", "\ue007")

        def select_shell(view):
            # The second window can tile the test app below the sidebar
            # breakpoint. Reveal the real drawer before choosing a writer.
            if driver.execute("return document.querySelector('#terminal-sidebar').hidden"):
                driver.click("#terminal-sidebar-toggle")
                wait(lambda: driver.execute("return !document.querySelector('#terminal-sidebar').hidden"),
                     "retained session drawer unavailable")
            if ssh:
                require(view and view.replace("-", "").isalnum(), "invalid test SSH view identity")
                selector = f'#ssh-view-tab-list [data-ssh-view="{view}"]'
                wait(lambda: driver.execute("""
                    const tab = document.querySelector(arguments[0]);
                    return tab instanceof HTMLButtonElement && !tab.disabled;
                """, [selector]), "The SSH tab did not become available after the previous operation")
                driver.type(selector, "\ue007")
            else:
                F["click_tab"](driver, view)

        def wait(predicate, label):
            return F["wait_for"](predicate, label, timeout=20)

        def snapshot():
            driver.click("#copy-visible")
            return state()["dump"]

        emitter = owned / "emitter.py"
        emitter.write_text(
            textwrap.dedent(r"""
            import base64, json, os, select, sys, termios, time, tty
            from pathlib import Path

            # The driver treats the destination's existence as completion.
            # Publish in the same directory only after closing the writer.
            def publish(path, value):
                pending = Path(path + ".pending")
                pending.write_text(value)
                pending.replace(path)

            op, payload, done = sys.argv[1:]
            if op in ("query", "waitquery"):
                if op == "waitquery":
                    while not Path(payload + ".go").exists():
                        time.sleep(0.01)
                old = termios.tcgetattr(0)
                tty.setraw(0)
                try:
                    os.write(1, b"\x1b]52;c;?\x1b\\")
                    response = bytearray()
                    wire_limit = 4 * 1024 * 1024
                    terminators = (b"\x1b\\", b"\x07")
                    # The owner streams this bounded response through a PTY with
                    # backpressure. Keep reading until a complete control frame.
                    deadline = time.monotonic() + 16
                    while len(response) <= wire_limit and not response.endswith(terminators):
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            break
                        if select.select([0], [], [], min(0.1, remaining))[0]:
                            chunk = os.read(0, min(8192, wire_limit - len(response) + 1))
                            if not chunk:
                                break
                            response.extend(chunk)
                    if len(response) <= wire_limit and response.endswith(terminators):
                        publish(done, response.hex())
                    else:
                        publish(done + ".error",
                            f"OSC52 response incomplete or oversized after {len(response)} bytes"
                        )
                finally:
                    termios.tcsetattr(0, termios.TCSANOW, old)
            else:
                if op == "wait":
                    while not Path(payload + ".go").exists():
                        time.sleep(0.01)
                os.write(1, b"\x1b]52;c;" + base64.b64encode(Path(payload).read_bytes()) + b"\x07")
                publish(done, "done")
            os.write(1, ("\r\nOSC_RESULT_" + Path(done).name + "\r\n").encode())
        """).lstrip()
        )
        counter = 0
        identities = []

        def clipboard():
            command = (
                ["xclip", "-selection", "clipboard", "-out"]
                if args.backend == "x11"
                else ["wl-paste", "--no-newline", "--type", "text/plain;charset=utf-8"]
            )
            try:
                return subprocess.check_output(
                    command, env=env, timeout=4, stderr=subprocess.DEVNULL
                )
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                return None

        def set_clipboard(data):
            command = (
                ["xclip", "-selection", "clipboard", "-quiet"]
                if args.backend == "x11"
                else ["wl-copy", "--foreground", "--type", "text/plain;charset=utf-8"]
            )
            process = subprocess.Popen(
                command,
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            cleanup.callback(F["stop_driver"], process)
            process.stdin.write(data)
            process.stdin.close()
            wait(lambda: clipboard() == data, "test clipboard owner unavailable")

        def native_focused_title():
            if args.backend == "x11":
                title = subprocess.check_output(
                    ["xdotool", "getwindowfocus", "getwindowname"],
                    env=env, text=True, timeout=3,
                )
                return title.strip()
            windows = [json.loads(subprocess.check_output(
                ["swaymsg", "-t", "get_tree", "-r"], env=env, text=True, timeout=3,
            ))]
            while windows:
                node = windows.pop()
                if node.get("focused"):
                    return node.get("name")
                windows.extend(node.get("nodes", []))
                windows.extend(node.get("floating_nodes", []))
            return None

        def require_read_response(response, text, case):
            received = bytes.fromhex(response.read_text())
            prefix, suffix = b"\x1b]52;c;", b"\x1b\\"
            expected = prefix + base64.b64encode(text) + suffix
            if received == expected:
                return
            evidence = {
                "received_bytes": len(received),
                "expected_bytes": len(expected),
                "empty_refusal": received == prefix + suffix,
                "complete_frame": received.startswith(prefix) and received.endswith(suffix),
                "first_difference": next(
                    (index for index, (actual, wanted) in enumerate(zip(received, expected)) if actual != wanted),
                    min(len(received), len(expected)),
                ),
            }
            (output / f"{case}-read-failure.json").write_text(json.dumps(evidence, indent=2) + "\n")
            raise AssertionError(f"{case} OSC52 read bytes changed: {json.dumps(evidence)}")

        def focus_once(title):
            if args.backend == "x11":
                xid = subprocess.check_output(
                    ["xdotool", "search", "--name", "^" + title + "$"],
                    env=env,
                    text=True,
                    timeout=3,
                ).splitlines()[-1]
                subprocess.run(
                    ["xdotool", "windowfocus", "--sync", xid], env=env, check=True,
                    timeout=3,
                )
            else:
                subprocess.run(
                    ["swaymsg", f'[title="^{title}$"] focus'],
                    env=env,
                    check=True,
                    timeout=3,
                    stdout=subprocess.DEVNULL,
                )

        def focus(title):
            if args.backend == "x11":
                def ready():
                    try:
                        focus_once(title)
                        return True
                    except (
                        subprocess.CalledProcessError,
                        IndexError,
                        subprocess.TimeoutExpired,
                    ):
                        return False

                wait(ready, "native focus window unavailable: " + title)
                return

            wait(
                lambda: confirm_native_focus(title, native_focused_title, focus_once),
                "native focus window unavailable: " + title,
            )
            subprocess.run(
                ["wtype", "-M", "shift", "-m", "shift"], env=env, check=True,
                timeout=3,
            )
            # A successful swaymsg only acknowledges the command. Wait for
            # the compositor and WebKit to agree before sending an OSC52
            # request that the application may otherwise correctly refuse.
            if title == "Aether":
                wait(
                    lambda: confirm_native_focus(title, native_focused_title, focus_once)
                    and driver.execute("return document.hasFocus() && !document.hidden;"),
                    "Aether document did not acquire Wayland focus",
                )

        def command(text):
            enter_fixture_command(driver, state, text)
            wait(
                lambda: state()["writable"] and not state()["draft"],
                "terminal input did not settle",
            )

        def identity(label):
            path = owned / (label + ".pid")
            command("printf '%s' \"$$\" > " + shlex.quote(str(path)))
            wait(
                lambda: path.is_file() and path.read_text().strip(),
                "shell pid not reported",
            )
            pid, birth = F["shell_identity"](path)
            identities.append(
                {"epoch": state()["current_tab"], "pid": pid, "birth": birth}
            )
            return identities[-1]

        def wait_emitter(done, message):
            error = Path(str(done) + ".error")
            wait(lambda: done.exists() or error.exists(), message)
            if error.exists():
                raise AssertionError(error.read_text())

        def emit(data, operation="set"):
            nonlocal counter
            if args.backend == "wayland":
                focus("Aether")
            counter += 1
            payload = owned / f"payload-{counter}"
            done = owned / f"done-{counter}"
            payload.write_bytes(data)
            command(
                "/usr/bin/python3 "
                + shlex.quote(str(emitter))
                + " "
                + operation
                + " "
                + shlex.quote(str(payload))
                + " "
                + shlex.quote(str(done))
            )
            if operation not in ("wait", "waitquery"):
                wait_emitter(done, "OSC52 emitter not finished")
                wait(
                    lambda: ("OSC_RESULT_" + done.name) in snapshot(),
                    "terminal did not parse the OSC52 boundary",
                )
            return payload, done

        write_selector = "#terminal-clipboard-ssh-write" if ssh else "#terminal-clipboard-enabled"
        read_selector = "#terminal-clipboard-ssh-read" if ssh else "#terminal-clipboard-read"

        def permission(value):
            driver.click("#terminal-clipboard-open")
            checkbox = driver.execute(
                "return document.querySelector(arguments[0]).checked;", [write_selector]
            )
            if checkbox != value:
                driver.click(write_selector)
            driver.click('#terminal-clipboard-form button[type="submit"]')
            wait(
                lambda: (
                    ("enabled" if value else "disabled")
                    in driver.execute(
                        "return document.querySelector('#terminal-clipboard-status').textContent;"
                    )
                ),
                "clipboard permission not applied",
            )
            if value and args.backend == "wayland":
                # wl-copy claimed the selection after GTK's initial focus
                # serial. WebDriver clicks and modifier masks do not produce
                # a new wl_keyboard.key serial. Send a non-text key while
                # the permission dialog still owns focus, before the write.
                subprocess.run(["wtype", "-k", "Shift_L"], env=env, check=True, timeout=3)
            driver.click("#terminal-clipboard-close")
            time.sleep(0.35)

        def permissions(write, read):
            driver.click("#terminal-clipboard-open")
            for selector, value in [(write_selector, write), (read_selector, read)]:
                if driver.execute("return document.querySelector(arguments[0]).checked;", [selector]) != value:
                    driver.click(selector)
            driver.click('#terminal-clipboard-form button[type="submit"]')
            expected = ("SSH" if ssh else "Terminal") + " clipboard writes " + ("enabled" if write else "disabled") + ". Reads " + ("enabled" if read else "disabled") + "."
            wait(lambda: driver.execute("return document.querySelector('#terminal-clipboard-status').textContent;") == expected,
                 "independent clipboard permissions did not apply")
            driver.click("#terminal-clipboard-close")
            time.sleep(0.4)

        provider_count = 0

        def delayed_provider_query(parked=None):
            nonlocal provider_count
            provider_count += 1
            permissions(False, True)
            provider_binary = owned / "delayed-clipboard-provider"
            if not provider_binary.exists():
                provider_source = owned / "delayed-clipboard-provider.c"
                provider_source.write_text(r"""
#include <gtk/gtk.h>
static const char *started, *release_path;
static gchar *payload;
static gsize payload_length;
static void provide(GtkClipboard *clipboard, GtkSelectionData *selection, guint info, gpointer data) {
    g_file_set_contents(started, "started", -1, NULL);
    while (!g_file_test(release_path, G_FILE_TEST_EXISTS)) g_usleep(10000);
    gtk_selection_data_set(selection, gtk_selection_data_get_target(selection), 8, (const guchar *)payload, payload_length);
}
int main(int argc, char **argv) {
    gtk_init(&argc, &argv);
    if (argc != 5) return 2;
    started = argv[1]; release_path = argv[2];
    if (!g_file_get_contents(argv[4], &payload, &payload_length, NULL)) return 3;
    GtkTargetEntry target = {"UTF8_STRING", 0, 0};
    GtkClipboard *clipboard = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
    if (!gtk_clipboard_set_with_data(clipboard, &target, 1, provide, NULL, NULL)) return 4;
    g_file_set_contents(argv[3], "ready", -1, NULL);
    gtk_main(); return 0;
}
""")
                flags = shlex.split(subprocess.check_output(["pkg-config", "--cflags", "--libs", "gtk+-3.0"], text=True))
                subprocess.run(["cc", str(provider_source), "-o", str(provider_binary), *flags], check=True)
            started = owned / f"provider-started-{provider_count}"
            release = owned / f"provider-release-{provider_count}"
            ready = owned / f"provider-ready-{provider_count}"
            data = owned / f"provider-data-{provider_count}"
            data.write_bytes(b"DEFERRED_CLIPBOARD_SECRET")
            spawn([str(provider_binary), str(started), str(release), str(ready), str(data)], f"delayed-provider-{provider_count}.log")
            wait(ready.exists, "controlled native clipboard provider did not claim selection")
            focus("Aether")
            time.sleep(1.1)
            payload, done = emit(b"", operation="waitquery")
            require(not started.exists(), "clipboard was read before terminal query")
            Path(str(payload) + ".go").touch()
            wait(started.exists, "native clipboard query did not reach controlled provider")
            require(not done.exists(), "clipboard query completed before deferred provider reply")
            if parked:
                select_shell(parked["epoch"])
                wait(lambda: state()["current_tab"] == parked["epoch"] and state()["writable"], "deferred read source did not park")
            else:
                driver.execute("document.hasFocus=()=>true;")
                focus("OSC52 Other")
            release.touch()
            wait_emitter(done, "retired deferred read did not finish")
            require_read_response(done, b"", "deferred-parked" if parked else "deferred-blur")
            driver.execute("delete document.hasFocus;")
            focus("Aether")
            if parked:
                select_shell(first["epoch"])
                wait(lambda: state()["current_tab"] == first["epoch"] and state()["writable"], "deferred read source did not return")
            time.sleep(0.3)
            require("DEFERRED_CLIPBOARD_SECRET" not in snapshot(), "retired callback reached the shell after completion")

        try:
            wait(lambda: F["opened_page"](driver), "native page not loaded")
            driver.execute(CLIPBOARD_DIAGNOSTICS)
            if args.input_ack_delay_ms > 0:
                driver.execute("""
                    const original = window.fetch.bind(window);
                    const delay = arguments[0];
                    window.fetch = async function(url, options) {
                      let args;
                      try { args = JSON.parse(options.body); } catch {}
                      const write = String(url).endsWith('/write_shell')
                        || (String(url).endsWith('/ssh_terminal')
                          && args?.action?.operation === 'request'
                          && args.action.command?.kind === 'write');
                      const response = await original(url, options);
                      if (write && window.fixtureDelayNextInputAck) {
                        window.fixtureDelayNextInputAck = false;
                        window.fixtureDelayedInputAckCount = (window.fixtureDelayedInputAckCount ?? 0) + 1;
                        await new Promise(resolve => setTimeout(resolve, delay));
                      }
                      return response;
                    };
                    return true;
                """, [args.input_ack_delay_ms])
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
            open_shell()
            wait(lambda: state()["writable"] and state()["current_tab"], "clipboard shell unavailable")
            focus("Aether")
            first = identity("first")
            sentinel = b"HOST_CLIPBOARD_READ_GUARD"
            set_clipboard(sentinel)
            emit(b"DENIED_DEFAULT")
            time.sleep(0.35)
            require(clipboard() == sentinel, "default OSC52 write reached provider")
            permission(True)
            approved = "approved 中文\r\nsecond line".encode()
            emit(approved)
            wait(
                lambda: clipboard() == approved,
                "approved OSC52 bytes not on native clipboard",
            )
            emit("hidden \u202evalue".encode())
            time.sleep(0.35)
            require(clipboard() == approved, "spoofing text reached clipboard")
            emit(b"x" * (100 * 1024 + 1))
            time.sleep(0.35)
            require(
                clipboard() == approved, "oversized clipboard text reached provider"
            )
            _, query = emit(b"", operation="query")
            require_read_response(query, b"", "default-denied")
            permissions(False, True)
            read_text = "clipboard read 中文\r\nsecond line".encode()
            set_clipboard(read_text)
            _, read_query = emit(b"", operation="query")
            require_read_response(read_query, read_text, "short")
            emit(b"WRITE_DENIED_WHILE_READ_ENABLED")
            time.sleep(0.35)
            require(clipboard() == read_text, "read consent implicitly authorized writes")
            maximum_read_bytes = (4 * 1024 * 1024 - 9) // 4 * 3
            maximum = ("中" * (maximum_read_bytes // 3) + "x" * (maximum_read_bytes % 3)).encode()
            require(len(maximum) == maximum_read_bytes, "bad limit fixture")
            set_clipboard(maximum)
            if args.input_ack_delay_ms > 0:
                driver.execute("window.fixtureDelayNextInputAck = true; return true;")
            _, maximum_query = emit(b"", operation="query")
            if args.input_ack_delay_ms > 0:
                require(driver.execute("return window.fixtureDelayedInputAckCount;") == 1,
                        "maximum read did not exercise its delayed input acknowledgment")
            require_read_response(maximum_query, maximum, "maximum")
            for invalid in [b"x" * (maximum_read_bytes + 1), b"invalid\xffUTF8"]:
                set_clipboard(invalid)
                _, refusal = emit(b"", operation="query")
                require_read_response(refusal, b"", "invalid-selection")
            permissions(True, False)
            set_clipboard(approved)
            other = spawn(
                [
                    "/usr/bin/python3",
                    "-c",
                    "import gi;gi.require_version('Gtk','3.0');from gi.repository import Gtk;w=Gtk.Window();w.set_title('OSC52 Other');w.add(Gtk.Label(label='Owned native focus boundary'));w.show_all();Gtk.main()",
                ],
                "other-focus.log",
            )
            if args.backend == "wayland":
                env["SWAYSOCK"] = next(
                    Path(env["XDG_RUNTIME_DIR"]).glob("sway-ipc.*.sock")
                ).as_posix()
            settle_competing_window(focus, native_focused_title, driver, wait)
            permissions(False, True)
            set_clipboard(read_text)
            payload, read_blur = emit(b"", operation="waitquery")
            driver.execute("document.hasFocus=()=>true;")
            focus("OSC52 Other")
            Path(str(payload) + ".go").touch()
            wait_emitter(read_blur, "unfocused read did not finish")
            require_read_response(read_blur, b"", "native-blur")
            driver.execute("delete document.hasFocus;")
            focus("Aether")
            permissions(True, False)
            set_clipboard(approved)
            if args.backend == "x11":
                delayed_provider_query()
                permissions(True, False)
                set_clipboard(approved)
            # The host must enforce native focus even if a web hint is forged.
            focus("Aether")
            payload, done = emit(b"DENIED_NATIVE_BLUR", operation="wait")
            driver.execute("document.hasFocus=()=>true;")
            wait(lambda: other.poll() is None, "owned focus window exited")
            focus("OSC52 Other")
            Path(str(payload) + ".go").touch()
            wait(done.exists, "unfocused application did not emit")
            time.sleep(0.5)
            require(clipboard() == approved, "unfocused native window wrote clipboard")
            driver.execute("delete document.hasFocus;")
            focus("Aether")
            time.sleep(0.35)
            require(clipboard() == approved, "retired native write replayed on focus")
            payload, done = emit(b"DENIED_PARKED_OWNER", operation="wait")
            open_shell(second=True)

            def second_writer():
                # Inspect the controls and tab strip in the same WebKit turn.
                current = state()
                if not current["writable"] or len(current["tabs"]) != 2:
                    return False
                selected = current["current_tab"]
                require(selected and selected != first["epoch"] and
                        set(current["tabs"]) == {first["epoch"], selected},
                        "writable second terminal did not identify its tab")
                return True

            wait(second_writer, "second writer unavailable")
            second = identity("second")
            Path(str(payload) + ".go").touch()
            wait(done.exists, "parked application did not emit")
            time.sleep(0.5)
            require(clipboard() == approved, "parked owner wrote native clipboard")
            select_shell(first["epoch"])
            wait(
                lambda: (
                    state()["current_tab"] == first["epoch"] and state()["writable"]
                ),
                "source writer not restored",
            )
            time.sleep(0.35)
            require(clipboard() == approved, "parked OSC52 replayed after activation")
            permissions(False, True)
            set_clipboard(read_text)
            payload, parked_read = emit(b"", operation="waitquery")
            select_shell(second["epoch"])
            wait(lambda: state()["current_tab"] == second["epoch"] and state()["writable"], "read target did not park")
            Path(str(payload) + ".go").touch()
            wait_emitter(parked_read, "parked read did not finish")
            require_read_response(parked_read, b"", "parked")
            select_shell(first["epoch"])
            wait(lambda: state()["current_tab"] == first["epoch"] and state()["writable"], "read owner did not return")
            permissions(True, False)
            set_clipboard(approved)
            if args.backend == "x11":
                delayed_provider_query(second)
                permissions(True, False)
                set_clipboard(approved)
            permission(False)
            emit(b"DENIED_DISABLED")
            time.sleep(0.35)
            require(clipboard() == approved, "disabled OSC52 write reached provider")
            for item in [first, second]:
                if state()["current_tab"] != item["epoch"]:
                    select_shell(item["epoch"])
                wait(
                    lambda: (
                        state()["current_tab"] == item["epoch"] and state()["writable"]
                    ),
                    "owned shell unavailable for close",
                )
                driver.close_terminal()
                wait(
                    lambda: F["birth"](item["pid"]) != item["birth"],
                    "clipboard fixture shell not reaped",
                )
            result = {
                "case_id": "PRODUCT.SSH.OSC52.NATIVE.001" if ssh else "PRODUCT.OSC52.NATIVE.001",
                "result": "passed",
                "backend": args.backend,
                "binary_sha256": args.sha256,
                "default_and_disabled_writes_denied": True,
                "approved_exact_utf8_crlf_write": True,
                "spoofing_and_oversize_denied": True,
                "default_and_disabled_reads_empty": True,
                "independent_opt_in_reads_exact_utf8": True,
                "maximum_4MiB_wire_response": True,
                "input_ack_delay_ms": args.input_ack_delay_ms,
                "oversize_and_invalid_utf8_reads_denied": True,
                "native_blur_and_parked_reads_denied": True,
                "deferred_gtk_focus_and_owner_checked": args.backend == "x11",
                "native_focus_and_parked_owner_denied": True,
                "retired_writes_never_replayed": True,
                "all_owned_children_reaped": True,
                "identities": identities,
            }
            (output / "authorization-ticks.json").write_text(
                json.dumps(driver.execute("return window.clipboardFixtureDiagnostics;"), indent=2) + "\n"
            )
        except BaseException:
            clipboard_evidence = {"emitter_count": counter, "ssh": ssh}
            with contextlib.suppress(Exception):
                value = clipboard()
                clipboard_evidence.update(
                    clipboard_bytes=None if value is None else len(value),
                    clipboard_sha256=None if value is None else hashlib.sha256(value).hexdigest(),
                )
            for field, script in [
                ("settings", "return document.querySelector('#terminal-clipboard-status')?.textContent;"),
                ("document_focused", "return document.hasFocus();"),
            ]:
                with contextlib.suppress(Exception):
                    clipboard_evidence[field] = driver.execute(script)
            with contextlib.suppress(Exception):
                clipboard_evidence["native_focused"] = native_focused_title() == "Aether"
            with contextlib.suppress(Exception):
                clipboard_evidence["authorization_ticks"] = driver.execute(
                    "return window.clipboardFixtureDiagnostics;"
                )
            (output / "failure-clipboard.json").write_text(
                json.dumps(clipboard_evidence, indent=2) + "\n"
            )
            with contextlib.suppress(Exception):
                current_state = state()
                safe_state = {
                    field: current_state.get(field)
                    for field in ["writable", "resize", "chooser", "split"]
                }
                safe_state["tab_count"] = len(current_state.get("tabs", []))
                safe_state["current_tab_present"] = bool(current_state.get("current_tab"))
                safe_state["draft_bytes"] = len(current_state.get("draft", "").encode())
                (output / "failure-state.json").write_text(
                    json.dumps(safe_state, indent=2) + "\n"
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
    parser.add_argument("--ssh-destination", help="OpenSSH alias for an owned loopback terminal fixture")
    parser.add_argument("--ssh-helper", type=Path)
    parser.add_argument("--ssh-socket", type=Path)
    parser.add_argument("--input-ack-delay-ms", type=int,
                        default=750 if os.environ.get("AETHER_FIXTURE_DELAY_INPUT_ACK") == "1" else 0,
                        help="Delay only the maximum-read command acknowledgment after native input acceptance")
    options = parser.parse_args()
    if not 0 <= options.input_ack_delay_ms <= 2000:
        parser.error("input acknowledgment delay must be from 0 to 2000 milliseconds")
    ssh_options = (options.ssh_destination, options.ssh_helper, options.ssh_socket)
    if any(value is not None for value in ssh_options) and not all(value is not None for value in ssh_options):
        parser.error("provide all three SSH fixture arguments together")
    if options.ssh_helper and (not options.ssh_helper.is_absolute() or not options.ssh_socket.is_absolute()):
        parser.error("SSH helper and fixture socket paths must be absolute")
    run(options)
