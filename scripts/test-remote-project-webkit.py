#!/usr/bin/env python3
"""Exercise SSH Files and read-only Workspace over a private loopback OpenSSH server."""
import argparse
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pwd
import runpy
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import zlib

native = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
wait = native["wait_for"]


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextlib.contextmanager
def runner_ssh_config(home, fixture):
    directory = home / ".ssh"
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink():
        raise RuntimeError("The isolated runner needs its own .ssh directory.")
    config = directory / "config"
    try:
        config.symlink_to(fixture)
    except FileExistsError as error:
        raise RuntimeError("The isolated runner already has an SSH client configuration.") from error
    try:
        yield
    finally:
        if config.is_symlink() and config.readlink() == fixture:
            config.unlink()


def exercise_files(driver, owned, *, wayland_env=None):
    project = owned / "remote-project"
    project.mkdir()
    local = owned / "local-project"
    local.mkdir()
    name = "same.md"
    remote_text = "Remote project 中文\n<script>literal</script>\n"
    (local / name).write_text("Local snapshot only\n")
    (project / name).write_text(remote_text)
    (project / "hidden-link").symlink_to(local / name)
    payload = bytes(range(256))
    binary = local / "sample.bin"
    binary.write_bytes(payload)

    def text(selector):
        return driver.execute(f"return document.querySelector({json.dumps(selector)}).textContent")
    def exists(selector):
        return driver.execute(f"return !!document.querySelector({json.dumps(selector)})")
    def choose(entry):
        selector = f'#files-entries option[value="{entry}"]'
        wait(lambda: exists(selector), f"missing remote entry {entry}")
        driver.click(selector)
    def status_contains(value):
        return wait(lambda: value in text("#files-status"), f"SSH Files status {value!r}, observed {text('#files-status')!r}")

    # Same basename in a user-selected local preview and in the remote project.
    driver.type("#preview-single", str(local / name))
    driver.click("#preview-show")
    wait(lambda: text("#preview-source") == "Local snapshot only\n", "local snapshot not opened")
    driver.click("#preview-close")
    driver.click("#ssh-files > summary")
    driver.type("#files-host", "aether-qa")
    driver.type("#files-root", str(project))
    driver.click("#files-open")
    choose(name)
    assert not exists('#files-entries option[value="hidden-link"]')
    driver.click("#files-preview")
    wait(lambda: text("#files-text") == remote_text, "wrong remote source")
    version = hashlib.sha256(remote_text.encode()).hexdigest()
    assert version in text("#files-version") and "aether-qa" in text("#files-version")
    assert not exists("#files-text script")
    (project / name).write_text("New revision\n")
    driver.click("#files-download")
    status_contains("changed since preview")
    assert not (owned / "downloads" / name).exists()
    driver.click("#files-preview")
    wait(lambda: text("#files-text") == "New revision\n", "new SSH file revision")
    driver.click("#files-download")
    downloaded = owned / "downloads" / name
    wait(lambda: downloaded.is_file(), "missing downloaded SSH snapshot")
    assert downloaded.read_bytes() == b"New revision\n"

    driver.type("#files-name", "new-folder")
    driver.click("#files-mkdir")
    choose("new-folder")
    driver.click("#files-enter")
    wait(lambda: text("#files-source").endswith("/new-folder"), "folder navigation")
    driver.type("#files-local", str(binary))
    driver.click("#files-upload")
    choose(binary.name)
    assert (project / "new-folder" / binary.name).read_bytes() == payload
    binary.write_bytes(b"replacement")
    driver.type("#files-local", str(binary))
    driver.click("#files-upload")
    status_contains("Could not create new SSH file")
    assert (project / "new-folder" / binary.name).read_bytes() == payload
    driver.click("#files-download")
    wait(lambda: (owned / "downloads" / binary.name).is_file(), "binary download")
    assert (owned / "downloads" / binary.name).read_bytes() == payload
    driver.click("#files-parent")
    choose(name)
    driver.click("#files-close")
    wait(lambda: text("#files-source") == "" and text("#files-text") == "", "retired file source")
    driver.click("#preview-show")
    wait(lambda: text("#preview-source") == "Local snapshot only\n", "local selection changed after SSH")
    driver.click("#preview-close")
    exercise_local_raster_size(driver, owned)
    exercise_local_source_find(driver, owned, wayland_env=wayland_env)
    exercise_local_markdown_reading(driver, owned, wayland_env=wayland_env)
    print(json.dumps({"ssh_files_native": ["local/remote source isolation", "versioned preview and download",
          "mkdir", "binary upload and download", "existing file preserved", "close"]}), flush=True)


def write_preview_png(path, width, height):
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    row = b"\0" + bytes((204, 63, 29)) * width
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(row * height))
        + chunk(b"IEND", b"")
    )


def exercise_local_raster_size(driver, owned):
    directory = owned / "local-project"
    large, tiny = directory / "large.png", directory / "tiny.png"
    write_preview_png(large, 1500, 1100)
    write_preview_png(tiny, 32, 17)

    def state():
        return driver.execute("""
            const v = document.querySelector('#preview-raster-viewport');
            const c = document.querySelector('#preview-raster');
            const original = document.querySelector('#preview-raster-original');
            return {visible: !v.hidden && !c.hidden, size: [c.width, c.height],
                    box: [c.clientWidth, c.clientHeight], viewport: [v.clientWidth, v.clientHeight],
                    original: original.checked, scroll: [v.scrollLeft, v.scrollTop],
                    pixel: Array.from(c.getContext('2d').getImageData(0, 0, 1, 1).data)};
        """)

    def show(path, size):
        driver.type("#preview-single", str(path))
        driver.click("#preview-show")

        def correct_image():
            current = state()
            return current if current["visible"] and current["size"] == size else None

        return wait(correct_image, f"local raster {size} not shown")

    fit = show(large, [1500, 1100])
    assert not fit["original"] and fit["scroll"] == [0, 0]
    assert all(0 < size < full for size, full in zip(fit["box"], fit["size"]))
    assert fit["pixel"] == [204, 63, 29, 255]
    driver.type("#preview-raster-original", " ")

    def at_original():
        current = state()
        return current if current["original"] and current["box"] == [1500, 1100] else None

    original = wait(at_original, "keyboard did not enter original raster size")
    assert original["pixel"] == fit["pixel"]
    assert all(view < size for view, size in zip(original["viewport"], original["box"]))
    edges = driver.execute("""
        const v = document.querySelector('#preview-raster-viewport');
        v.scrollLeft = v.scrollWidth;
        v.scrollTop = v.scrollHeight;
        return [v.scrollLeft > 0 && v.scrollLeft + v.clientWidth === v.scrollWidth,
                v.scrollTop > 0 && v.scrollTop + v.clientHeight === v.scrollHeight];
    """)
    assert edges == [True, True]
    driver.click("#preview-close")
    next_image = show(tiny, [32, 17])
    assert not next_image["original"] and next_image["box"] == [32, 17]
    assert next_image["scroll"] == [0, 0]
    driver.click("#preview-close")
    assert not state()["visible"]
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.ORIGINAL_RASTER_SIZE",
                      "fit_css": fit["box"], "original_css": original["box"],
                      "edges": edges, "next_image_css": next_image["box"]}), flush=True)

    fixture = Path(__file__).resolve().parents[1] / "tests" / "raster-fixtures.json"
    jpeg = directory / "baseline.jpg"
    jpeg.write_bytes(base64.b64decode(json.loads(fixture.read_text(encoding="utf-8"))["jpeg"],
                                     validate=True))
    image = show(jpeg, [2, 3])
    assert not image["original"] and image["box"] == [2, 3] and image["scroll"] == [0, 0]
    rgba = driver.execute("""
        const canvas = document.querySelector('#preview-raster');
        return Array.from(canvas.getContext('2d').getImageData(0, 0, 2, 3).data);
    """)
    # JPEG decoders may round RGB conversion differently; alpha must be exact.
    assert len(rgba) == 24 and all(
        rgba[offset + 3] == 255
        and all(abs(rgba[offset + channel] - expected) <= 3
                for channel, expected in enumerate((19, 40, 61)))
        for offset in range(0, len(rgba), 4)
    ), rgba
    driver.click("#preview-close")
    closed = state()
    assert not closed["visible"] and closed["size"] == [1, 1] and closed["pixel"] == [0, 0, 0, 0]
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.BASELINE_JPEG",
                      "canvas": image["size"], "rgba": rgba, "cleared": True}), flush=True)


def exercise_local_source_find(driver, owned, *, wayland_env=None):
    source = owned / "local-project" / "LongSource.tsx"
    target = "AETHER_SOURCE_FIND_142"
    lines = [f"// filler line {index:03d}" for index in range(1, 221)]
    lines[141] = f"// {target} 中文"
    source.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8")
    driver.type("#preview-single", str(source))
    driver.click("#preview-show")

    def view():
        return driver.execute("""
            const panel = document.querySelector('#file-preview');
            const body = document.querySelector('#preview-source');
            const query = document.querySelector('#preview-source-query');
            const mark = body.querySelector('mark');
            const bounds = panel.getBoundingClientRect();
            const box = mark?.getBoundingClientRect();
            return {open: !panel.hidden, source: body.textContent,
                    mark: mark?.textContent ?? null, scroll: panel.scrollTop,
                    panel_height: [panel.clientHeight, panel.scrollHeight],
                    panel_bounds: [bounds.top, bounds.bottom],
                    mark_bounds: box ? [box.top, box.bottom] : null,
                    outer: [document.scrollingElement.scrollLeft, document.scrollingElement.scrollTop],
                    focused: document.activeElement?.id,
                    query_exact: query.value === arguments[0],
                    next_enabled: !document.querySelector('#preview-source-next').disabled,
                    status: document.querySelector('#preview-source-find-status').textContent,
                    keys: window.aetherSourceFindKeys ?? [],
                    visible: !!box && box.top >= bounds.top && box.bottom <= bounds.bottom};
        """, [target])

    def receipt(phase):
        current = view()
        snapshot = {key: value for key, value in current.items() if key not in ("source", "mark")}
        snapshot["exact_mark"] = current["mark"] == target
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND_STAGE",
                          "phase": phase, **snapshot}), flush=True)

    wait(lambda: target in view()["source"], "long local source snapshot not displayed")
    before = view()
    assert before["open"] and before["scroll"] == 0 and before["mark"] is None
    driver.type("#preview-source-query", target)

    def query_registered():
        current = view()
        return current["query_exact"] and current["next_enabled"] and current["status"] == "1 match"

    try:
        wait(query_registered, "source Find query did not register one match before Enter")
    except AssertionError:
        receipt("query-not-registered")
        raise
    receipt("query-registered")
    driver.execute("""
        window.aetherSourceFindKeys = [];
        document.querySelector('#preview-source-query').addEventListener('keydown', event => {
            if (window.aetherSourceFindKeys.length >= 4) return;
            window.aetherSourceFindKeys.push({enter: event.key === 'Enter', location: event.location,
                trusted: event.isTrusted, composing: event.isComposing, repeat: event.repeat});
        }, true);
    """)
    driver.type("#preview-source-query", "\ue006")

    def exact_match():
        current = view()
        return current if current["mark"] == target else None

    def visible_match():
        current = exact_match()
        return current if current and current["visible"] else None

    try:
        wait(exact_match, "source Find Enter did not activate the registered match")
        receipt("enter-activated")
        matched = wait(visible_match, "source Find mark remained outside the sidebar")
    except AssertionError:
        receipt("keyboard-failed")
        try:
            driver.click("#preview-source-next")
            receipt("next-button-comparison")
        except (AssertionError, RuntimeError, OSError) as comparison_error:
            print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND_STAGE",
                              "phase": "next-button-comparison-error",
                              "kind": type(comparison_error).__name__}), flush=True)
        raise
    assert any(key["enter"] and key["trusted"] and not key["composing"] for key in matched["keys"])
    assert matched["source"] == before["source"]
    assert matched["scroll"] > 0 and matched["outer"] == before["outer"]
    assert matched["focused"] == "preview-source-query"
    driver.type("#preview-source-query", "\ue00c")
    wait(lambda: not view()["open"], "Escape did not close the focused source preview")
    assert view()["focused"] == "preview-show"
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND",
                      "offscreen_line": 142, "visible_mark": True,
                      "outer_scroll_unchanged": True, "escape_closed": True}), flush=True)

    driver.click("#preview-show")
    wait(lambda: view()["open"] and target in view()["source"],
         "could not reopen the source preview for the Find shortcut")
    driver.click("#preview-source")
    wait(lambda: view()["focused"] == "preview-source", "source text did not receive focus")
    outer = view()["outer"]
    driver.execute("""
        window.aetherSourceFindShortcut = [];
        document.querySelector('#file-preview').addEventListener('keydown', event => {
            const keys = window.aetherSourceFindShortcut;
            if (keys.length < 6) keys.push({
                source: event.target.id === 'preview-source', trusted: event.isTrusted,
                ctrl: event.ctrlKey, f: event.key.toLowerCase() === 'f',
                composing: event.isComposing
            });
        }, true);
    """)
    input_path = "wayland-seat" if wayland_env is not None else "webdriver"
    try:
        press_preview_find(driver, wayland_env, "source-find-shortcut")
        wait(lambda: view()["focused"] == "preview-source-query", "source Ctrl+F did not focus Find")
        keys = driver.execute("return window.aetherSourceFindShortcut")
        assert any(key["source"] and key["trusted"] and key["ctrl"] and key["f"] and not key["composing"]
                   for key in keys), "missing trusted source Ctrl+F event"
        assert view()["scroll"] == 0 and view()["outer"] == outer
    except (AssertionError, RuntimeError, OSError, subprocess.SubprocessError):
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND_SHORTCUT_STAGE",
                          "input": input_path, "focused_source": view()["focused"] == "preview-source",
                          "focused_query": view()["focused"] == "preview-source-query",
                          "keys": driver.execute("return window.aetherSourceFindShortcut")}), flush=True)
        raise
    driver.type("#preview-source-query", "\ue00c")
    wait(lambda: not view()["open"] and view()["focused"] == "preview-show",
         "Escape did not restore the preview button after the Find shortcut")
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND_SHORTCUT",
                      "input": input_path, "trusted_ctrl_f": True, "query_focused": True,
                      "outer_scroll_unchanged": True, "escape_closed": True}), flush=True)


def press_preview_find(driver, wayland_env, key_id):
    if wayland_env is not None:
        # Feed the private compositor's seat on Wayland. WebDriver's key
        # actions previously left the source focused on this backend.
        subprocess.run(["wtype", "-M", "ctrl", "-k", "f", "-m", "ctrl"],
                       env=wayland_env, check=True, timeout=7)
    else:
        ctrl = "\ue009"
        try:
            driver.command("POST", "/actions", {"actions": [{
                "type": "key", "id": key_id,
                "actions": [{"type": "keyDown", "value": ctrl}, {"type": "keyDown", "value": "f"},
                            {"type": "keyUp", "value": "f"}, {"type": "keyUp", "value": ctrl}],
            }]})
        finally:
            driver.command("DELETE", "/actions")


def exercise_local_markdown_reading(driver, owned, *, wayland_env=None):
    path = owned / "reading.md"
    heading = "Aether Markdown 中文"
    image = '<img src="https://example.invalid/never-load">'
    source = f"# {heading}\n\n- [Not a link](https://example.invalid)\n\n~~~html\n{image}\n~~~\n"
    path.write_text(source, encoding="utf-8")
    driver.type("#preview-single", str(path))
    driver.click("#preview-show")

    def view():
        return driver.execute("""
            const get = id => document.getElementById(id);
            const pane = get('preview-markdown'), source = get('preview-source');
            return {text: source.textContent, textVisible: !source.hidden,
                    formatted: !pane.hidden, heading: pane.querySelector('h2')?.textContent,
                    code: pane.querySelector('code')?.textContent,
                    list: pane.querySelector('li')?.textContent,
                    interactive: pane.querySelectorAll('a, img, iframe, script, style').length,
                    button: get('preview-markdown-toggle').getAttribute('aria-pressed'),
                    find: !get('preview-source-tools').hidden,
                    focused: document.activeElement?.id, outer: window.scrollY};
        """)

    wait(lambda: view()["text"] == source, "Markdown source snapshot did not open")
    assert view()["textVisible"] and view()["find"] and not view()["formatted"]
    driver.click("#preview-markdown-toggle")
    formatted = wait(lambda: (current := view())["formatted"] and current,
                     "Markdown reading view did not open")
    assert not formatted["textVisible"] and not formatted["find"] and formatted["button"] == "true"
    assert formatted["heading"] == heading and formatted["code"] == image
    assert formatted["list"] == "[Not a link](https://example.invalid)" and formatted["interactive"] == 0
    driver.click("#preview-markdown-toggle")
    restored = wait(lambda: (current := view())["textVisible"] and current,
                    "Markdown source view did not return")
    assert restored["text"] == source and restored["find"] and not restored["formatted"]
    assert restored["button"] == "false"
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.MARKDOWN_READING",
                      "source_restored": True, "no_active_markup": True}), flush=True)

    driver.click("#preview-markdown-toggle")
    wait(lambda: (current := view())["formatted"] and current["focused"] == "preview-markdown-toggle",
         "Markdown reading did not retain preview focus")
    outer = view()["outer"]
    driver.execute("""
        window.aetherMarkdownFindKey = false;
        document.querySelector('#file-preview').addEventListener('keydown', event => {
            if (event.target.id === 'preview-markdown-toggle' && event.isTrusted && event.ctrlKey &&
                event.key.toLowerCase() === 'f' && !event.isComposing)
                window.aetherMarkdownFindKey = true;
        }, true);
    """)
    press_preview_find(driver, wayland_env, "markdown-find-shortcut")
    found = wait(lambda: (current := view())["focused"] == "preview-source-query" and current,
                 "Markdown Ctrl+F did not focus source Find")
    assert found["find"] and found["textVisible"] and not found["formatted"]
    assert found["text"] == source and found["outer"] == outer
    assert driver.execute("return window.aetherMarkdownFindKey")
    driver.click("#preview-close")
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.MARKDOWN_FIND_SHORTCUT",
                      "trusted_ctrl_f": True, "query_focused": True,
                      "outer_scroll_unchanged": True}), flush=True)


def exercise_workspace(driver, binary, host_id, store):
    def command(kind, value):
        return native["workspace_command"](store, kind, value)["Ok"]
    chat = command("CreateChat", {"title": "Loopback conversation"})["Chat"]["chat"]["row"]["id"]
    record = dict(conversation=chat, event_id="external:qa", revision="r1", source="ImportedHistory",
                  message_sequence=None, text="Loopback evidence version one", truncated=False)
    def index(doc):
        assert command("IndexText", {"documents": [doc]}) == "Ack"
    index(record)
    for number in range(100):
        command("CreateChat", {"title": f"Catalog page fixture {number:03}"})
    for number in range(31):
        index({**record, "event_id": f"external:page{number:02}", "text": f"Paged fixture document {number:02}"})

    def state():
        return driver.execute("""
            const el=id=>document.querySelector('#rws-'+id);
            return {ready:!el('submit').disabled, status:el('status').textContent,
                    options:Array.from(el('conversation').options,o=>o.textContent),
                    hits:el('hits').childElementCount, text:el('text').textContent,
                    source:el('source').textContent, anchor:el('anchor').textContent,
                    open:!el('document').hidden, busy:el('refresh').disabled,
                    next:!el('next').disabled, more:!el('more').hidden,
                    connectReady:!el('connect').hidden && !el('host-id').disabled
                        && !el('open').disabled && el('disconnect').disabled};
        """)
    def disconnected():
        current = state()
        return current["connectReady"] and not current["source"] and not current["open"] and not current["text"]

    driver.click("#ssh-workspace > summary")
    driver.type("#rws-alias", "aether-qa")
    driver.type("#rws-executable", str(binary))
    driver.type("#rws-host-id", "wrong-fixture-id")
    driver.click("#rws-open")
    wait(lambda: "identity" in state()["status"].lower() and not state()["busy"], "mismatched Workspace identity not rejected")
    assert "Loopback conversation" not in state()["options"]
    driver.click("#rws-disconnect")
    wait(disconnected, "mismatched Workspace view did not disconnect before reconnect")
    driver.clear("#rws-host-id")
    driver.type("#rws-host-id", host_id)
    driver.click("#rws-open")
    wait(lambda: state()["next"] and len(state()["options"]) == 101, "first remote catalog page")
    first_titles = set(state()["options"][1:])
    driver.click("#rws-next")
    wait(lambda: not state()["busy"] and not state()["next"] and len(state()["options"]) == 2, "next remote catalog page")
    last_title = state()["options"][1]
    assert last_title not in first_titles and "Loopback conversation" in first_titles | {last_title}
    driver.type("#rws-query", "Paged fixture document")
    driver.click("#rws-submit")
    wait(lambda: state()["hits"] == 30 and state()["more"] and not state()["busy"], "first remote evidence page")
    driver.execute("window.retiredHit = document.querySelector('#rws-hits button');")
    driver.click("#rws-more")
    wait(lambda: state()["hits"] == 1 and not state()["more"] and not state()["busy"], "next remote evidence page")
    driver.execute("window.retiredHit.click();")
    driver.click("#rws-hits button")
    wait(lambda: state()["text"].startswith("Paged fixture document "), "document on second remote page")
    driver.clear("#rws-query")
    driver.type("#rws-query", "Loopback evidence")
    driver.click("#rws-submit")
    wait(lambda: state()["hits"] == 1 and not state()["busy"], "remote search")
    new = {**record, "revision": "r2", "text": "Loopback evidence version two"}
    index(new)
    driver.click("#rws-hits button")
    wait(lambda: "revision changed" in state()["status"].lower(), "remote stale revision was not rejected")
    assert not state()["open"]
    driver.click("#rws-submit")
    wait(lambda: state()["hits"] == 1 and not state()["busy"], "updated remote search")
    driver.click("#rws-hits button")
    wait(lambda: state()["text"] == new["text"], "remote evidence not opened")
    assert host_id in state()["source"] and "r2" in state()["anchor"]
    driver.click("#rws-disconnect")
    wait(disconnected, "remote evidence not retired and connection form not restored")
    print(json.dumps({"ssh_workspace_native": ["wrong identity rejected", "paged read-only catalog",
          "paged evidence search", "replaced revision refused", "exact document", "disconnect"]}), flush=True)


def exercise(app, helper, backend, compositor_libraries, terminal_only=False, use_runner_config=False):
    uid = os.getuid()
    account = pwd.getpwuid(uid)
    home = Path(account.pw_dir)
    runtime = Path(f"/run/user/{uid}")
    if use_runner_config or not runtime.is_dir() or runtime.stat().st_uid != uid:
        # OpenSSH StrictModes checks the ancestors of AuthorizedKeysFile.
        runtime = home
    with tempfile.TemporaryDirectory(prefix="aether-remote-", dir=runtime) as temporary, contextlib.ExitStack() as stack:
        owned = Path(temporary)
        def start(argv, log, env=None):
            output = stack.enter_context((owned / log).open("wb"))
            child = subprocess.Popen(argv, cwd=owned, env=env, stdout=output, stderr=output, start_new_session=True)
            stack.callback(native["stop_driver"], child)
            return child

        ssh = owned / "client-ssh"
        ssh.mkdir(mode=0o700)
        host_key, key = owned / "host-key", ssh / "key"
        for filename in [host_key, key]:
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", filename], check=True)
        ssh_port = port()
        (ssh / "known_hosts").write_text(f"[127.0.0.1]:{ssh_port} " + host_key.with_suffix(".pub").read_text())
        (ssh / "config").write_text(f"""Host aether-qa
    HostName 127.0.0.1
    Port {ssh_port}
    User {account.pw_name}
    IdentityFile {key}
    IdentitiesOnly yes
    UserKnownHostsFile {ssh}/known_hosts
    GlobalKnownHostsFile /dev/null
    UpdateHostKeys no
""")
        state = owned / "remote-state"
        config = owned / "sshd.conf"
        config.write_text(f"""ListenAddress 127.0.0.1
Port {ssh_port}
HostKey {host_key}
PidFile {owned}/sshd.pid
AuthorizedKeysFile {key}.pub
AllowUsers {account.pw_name}
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
DisableForwarding yes
PermitTTY no
PermitUserRC no
SetEnv JTERM_WORKSPACE_STATE_DIR={state}
""")
        daemon = start(["/usr/sbin/sshd", "-D", "-e", "-f", config], "sshd.log")
        wait(lambda: (owned / "sshd.pid").is_file() or daemon.poll() is not None, "private sshd")
        if use_runner_config:
            # The hosted runner's account is disposable and its user namespaces
            # may be restricted. Both native SSH clients still use OpenSSH config.
            stack.enter_context(runner_ssh_config(home, ssh / "config"))
            wrap = []
        else:
            # Give only the test processes this SSH host and key configuration.
            wrap = ["bwrap", "--dev-bind", "/", "/", "--ro-bind", ssh / "config", "/etc/ssh/ssh_config"]
            personal = home / ".ssh"
            if personal.is_dir():
                wrap += ["--ro-bind", ssh, personal]
            wrap += ["--"]
        probe = subprocess.run([*wrap, "/usr/bin/ssh", "-oBatchMode=yes",
                                "-oStrictHostKeyChecking=yes", "aether-qa", "true"],
                               capture_output=True, text=True, timeout=10)
        if probe.returncode:
            raise RuntimeError(f"Loopback SSH failed: {probe.stderr}\n{(owned / 'sshd.log').read_text()}")
        if terminal_only:
            script = Path(__file__).with_name("test-ssh-terminal-webview.py").resolve()
            subprocess.run([*wrap, sys.executable, "-B", script, app, "aether-qa", helper],
                           check=True, timeout=180)
            return
        remote_env = os.environ | {"JTERM_WORKSPACE_STATE_DIR": str(state)}
        host = start([app, "--jterm-session-host"], "host.log", remote_env)
        store = state / "run" / "host.sock"
        wait(lambda: store.is_socket() or host.poll() is not None, "remote Workspace daemon")
        host_id = subprocess.check_output([app, "--jterm-workspace-host-id"], env=remote_env, text=True).strip()

        env = os.environ | {"TAURI_WEBVIEW_AUTOMATION": "true", "GDK_BACKEND": backend,
                            "LIBGL_ALWAYS_SOFTWARE": "1", "AETHER_SSH_TERMINAL_HELPER": str(helper),
                            "JTERM_WORKSPACE_STATE_DIR": str(owned / "local-state")}
        for setting in ["CONFIG", "CACHE", "DATA", "STATE", "RUNTIME"]:
            directory = owned / setting.lower()
            directory.mkdir(mode=0o700)
            env["XDG_RUNTIME_DIR" if setting == "RUNTIME" else f"XDG_{setting}_HOME"] = str(directory)
        downloads = owned / "downloads"
        downloads.mkdir()
        (owned / "config" / "user-dirs.dirs").write_text(f'XDG_DOWNLOAD_DIR="{downloads}"\n')
        if backend == "wayland":
            env.pop("DISPLAY", None)
            runtime_dir = Path(env["XDG_RUNTIME_DIR"])
            config = owned / "sway.conf"
            config.write_text("xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n")
            compositor_env = env | {"WLR_BACKENDS": "headless", "WLR_RENDERER": "pixman", "WLR_LIBINPUT_NO_DEVICES": "1"}
            if compositor_libraries:
                compositor_env["LD_LIBRARY_PATH"] = str(compositor_libraries.resolve(strict=True))
            compositor = start(["sway", "--unsupported-gpu", "-c", config], "sway.log", compositor_env)
            def display():
                if compositor.poll() is not None:
                    raise RuntimeError((owned / "sway.log").read_text())
                return next((p.name for p in runtime_dir.glob("wayland-*") if p.is_socket()), None)
            env["WAYLAND_DISPLAY"] = wait(display, "private Wayland compositor")
            start(["wtype", "-s", "600000", "-k", "F24"], "seat.log", env)
        driver_port = port()
        driver = native["Driver"](driver_port)
        webdriver = shutil.which("WebKitWebDriver")
        if not webdriver:
            raise RuntimeError("WebKitWebDriver is required")
        process = start([*wrap, webdriver, "--host=127.0.0.1", f"--port={driver_port}"], "driver.log", env)
        def ready():
            if process.poll() is not None:
                raise RuntimeError((owned / "driver.log").read_text())
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False
        wait(ready, "private WebKitWebDriver")
        driver.open(app)
        stack.callback(driver.close)
        wait(lambda: native["opened_page"](driver), "Aether's embedded page")
        try:
            exercise_files(driver, owned, wayland_env=env if backend == "wayland" else None)
            exercise_workspace(driver, app, host_id, store)
            def digest(path):
                sha = hashlib.sha256()
                with path.open("rb") as content:
                    for chunk in iter(lambda: content.read(1024 * 1024), b""):
                        sha.update(chunk)
                return sha.hexdigest()
            print(json.dumps({"case": "PRODUCT.REMOTE.001.NATIVE.001", "backend": backend, "result": "passed",
                              "desktop_sha256": digest(app), "helper_sha256": digest(helper)}), flush=True)
        except Exception:
            print(driver.execute("return ['files-status','rws-status','rws-source'].map(id=>document.getElementById(id).textContent)"), flush=True)
            print((owned / "sshd.log").read_text()[-2000:], flush=True)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--interactive-terminal", action="store_true",
                        help="exercise the SSH terminal and reconnect over a private X11 display")
    parser.add_argument("--runner-ssh-config", action="store_true",
                        help="use an empty SSH configuration slot in the disposable runner account")
    args = parser.parse_args()
    if args.interactive_terminal and args.backend != "x11":
        parser.error("--interactive-terminal uses a private X11 display")
    exercise(args.aether.resolve(strict=True), args.helper.resolve(strict=True), args.backend,
             args.compositor_libraries, args.interactive_terminal, args.runner_ssh_config)
