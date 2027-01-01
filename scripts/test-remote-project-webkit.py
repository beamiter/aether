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
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
from urllib.parse import quote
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


def exercise_snapshot_search(driver):
    def marked():
        return driver.execute("""
            const range = CSS.highlights?.get('aether-files-hit')?.values().next().value;
            return range?.toString() ?? document.querySelector('#files-text mark')?.textContent;
        """)

    driver.type("#files-find", "script")
    wait(lambda: marked() == "script", "literal match in SSH preview")
    driver.type("#files-find", "\ue007")
    wait(lambda: driver.execute("return document.querySelector('#files-find-status').textContent")
         == "Match 2 of 2 · Line 2", "next occurrence on same line")
    driver.type("#files-goto-line", "1:16\ue007")
    wait(lambda: marked() == "中", "Unicode column in SSH preview")
    driver.click("#files-preview")
    wait(lambda: driver.execute("return !document.querySelector('#files-preview').disabled"),
         "re-reading the SSH preview")
    assert marked() == "中", "previewing the same revision discarded the jump"
    assert driver.execute("""
        return document.querySelector('#files-find').value === 'script' &&
               document.querySelector('#files-goto-line').value === '1:16'
    """)


def exercise_files(driver, owned, *, wayland_env=None, files_only=False, file_protocol=4):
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
        wait(lambda: not driver.execute("return document.querySelector('#files-entries').disabled"), "remote entries busy")
        selected = driver.execute("return Array.from(document.querySelector('#files-entries').selectedOptions,o=>o.value)")
        for current in selected:
            if current != entry:
                driver.click(f'#files-entries option[value="{current}"]')
        if entry not in selected:
            driver.click(selector)
    def status_contains(value):
        try:
            return wait(lambda: value in text("#files-status"), f"SSH Files status {value!r}")
        except AssertionError as error:
            raise AssertionError(f"SSH Files expected {value!r}, observed {text('#files-status')!r}") from error

    def check_local_selection():
        driver.click("#preview-show")
        wait(lambda: text("#preview-source") == "Local snapshot only\n", "local preview did not open its own file")
        driver.click("#preview-close")

    # Same basename in a user-selected local preview and in the remote project.
    driver.type("#preview-single", str(local / name))
    check_local_selection()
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
    exercise_snapshot_search(driver)
    assert text("#files-text") == remote_text and version in text("#files-version")
    # The new file has the same byte length. A size check alone must not pass,
    # and a rejected checksum must leave the SSH project available for retry.
    (project / name).write_text(remote_text.replace("Remote", "remote", 1))
    driver.click("#files-download")
    status_contains("changed since preview")
    assert not (owned / "downloads" / name).exists()
    (project / name).write_text("New revision\n")
    driver.click("#files-download")
    status_contains("changed since preview")
    assert not (owned / "downloads" / name).exists()
    driver.click("#files-preview")
    wait(lambda: text("#files-text") == "New revision\n", "new SSH file revision")
    assert driver.execute("return !document.querySelector('#files-find').value && !document.querySelector('#files-goto-line').value")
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
    if file_protocol == 1:
        assert driver.execute("return ['new-file','rename','delete','copy','cut','paste'].every(name=>document.getElementById('files-'+name).disabled)")
        print(json.dumps({"case": "PRODUCT.REMOTE.FILES.LEGACY.NATIVE.001", "result": "passed",
                          "checks": ["negotiated legacy fallback", "versioned preview/download", "mkdir/upload", "management controls disabled"]}), flush=True)
    else:
        exercise_file_management(driver, project, choose, status_contains)
        if file_protocol >= 3:
            check_local_selection()
            exercise_file_streaming(driver, project, local, owned / "downloads", choose, status_contains)
            # The streaming journey deliberately reloads the WebView. Its
            # new file picker needs a new selection from the local user.
            driver.type("#preview-single", str(local / name))
            if file_protocol == 4:
                exercise_directory_transfer(driver, local, project, owned / "downloads", choose, status_contains, wayland_env)
                exercise_cross_host_files(driver, owned, project, choose, status_contains)
                exercise_local_files(driver, owned, project, choose, status_contains, wayland_env=wayland_env)
            else:
                assert driver.execute("return document.querySelector('#files-upload-folder').disabled")
        else:
            assert driver.execute("return document.querySelector('#files-transfer-limit').textContent") == "1 MiB"
            print(json.dumps({"case": "PRODUCT.REMOTE.FILES.LEGACY_MANAGED.NATIVE.001", "result": "passed",
                              "checks": ["negotiated v2 management", "legacy upload and download path"]}), flush=True)
    driver.click("#files-close")
    wait(lambda: text("#files-source") == "" and text("#files-text") == "", "retired file source")
    if file_protocol >= 3:
        # The private SSH server shares this Linux procfs. A regular file
        # with a reported size of zero can still contain bytes.
        virtual = Path("/proc/sys/kernel/ostype")
        virtual_bytes = virtual.read_bytes()
        assert virtual_bytes and virtual.stat().st_size == 0
        if driver.execute("return document.querySelector('#files-location').value") != "ssh":
            driver.click('#files-location option[value="ssh"]')
        driver.clear("#files-host")
        driver.type("#files-host", "aether-qa")
        driver.clear("#files-root")
        driver.type("#files-root", str(virtual.parent))
        driver.click("#files-open")
        choose(virtual.name)
        driver.click("#files-preview")
        wait(lambda: text("#files-text") == virtual_bytes.decode(), "virtual file did not preview")
        driver.click("#files-download")
        status_contains("Downloaded to")
        assert (owned / "downloads" / virtual.name).read_bytes() == virtual_bytes
        driver.click("#files-close")
        wait(lambda: text("#files-source") == "", "retired virtual file project")
        print(json.dumps({"case": "PRODUCT.REMOTE.FILES.VIRTUAL.NATIVE.001", "result": "passed",
                          "bytes": len(virtual_bytes), "reported_size": 0}), flush=True)
    check_local_selection()
    if not files_only:
        exercise_local_raster_size(driver, owned)
        exercise_local_source_find(driver, owned, wayland_env=wayland_env)
        exercise_local_markdown_reading(driver, owned, wayland_env=wayland_env)
    print(json.dumps({"ssh_files_native": ["local/remote source isolation", "versioned preview and download",
          "mkdir", "binary upload and download", "existing file preserved", "close"]}), flush=True)


def x11_folder_window(title):
    def chooser_window():
        result = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", f"^{title}$"],
                                check=False, capture_output=True, text=True, timeout=4)
        ids = result.stdout.split() if not result.returncode else []
        assert len(ids) <= 1
        return ids[0] if ids else None

    return wait(chooser_window, f"the native chooser {title!r} did not open")


def accept_x11_folder(title, path, *, button):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    window = x11_folder_window(title)
    pid = int(subprocess.check_output(["xdotool", "getwindowpid", window], text=True, timeout=4))
    dialog = wait(lambda: native["vim9_file_chooser"](Atspi, pid, title=title),
                  "GTK folder chooser did not expose its accessible window")
    subprocess.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=6)
    native["accept_native_folder"](Atspi, dialog, path, button=button)
    wait(lambda: native["vim9_file_chooser"](Atspi, pid, closed=True, title=title),
         "the GTK chooser did not accept the selected folder")


def wayland_folder_window(title, environment):
    runtime = Path(environment["XDG_RUNTIME_DIR"])
    ipc = wait(lambda: next((path for path in runtime.glob("sway-ipc.*.sock") if path.is_socket()), None),
               "private Sway IPC socket")
    def nodes(node):
        yield node
        for child in node.get("nodes", []) + node.get("floating_nodes", []):
            yield from nodes(child)
    def chooser():
        tree = json.loads(subprocess.check_output(["swaymsg", "-s", str(ipc), "-t", "get_tree", "-r"],
                                                 env=environment, text=True, timeout=4))
        matches = [node for node in nodes(tree) if node.get("name") == title and node.get("pid")]
        assert len(matches) <= 1, "ambiguous native Wayland folder chooser"
        return matches[0] if matches else None
    window = wait(chooser, f"native Wayland chooser {title!r}")
    subprocess.run(["swaymsg", "-s", str(ipc), f"[con_id={int(window['id'])}] focus"],
                   env=environment, stdout=subprocess.DEVNULL, check=True, timeout=4)
    return window, ipc


def folder_accessibility(pid, title):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    dialog = wait(lambda: native["vim9_file_chooser"](Atspi, pid, title=title), "accessible native folder chooser")
    return Atspi, dialog


def folder_descendants(node):
    from gi.repository import GLib
    try:
        count = node.get_child_count()
    except GLib.GError:
        return
    for index in range(count):
        try:
            child = node.get_child_at_index(index)
        except GLib.GError:
            continue
        if child is not None:
            yield child
            yield from folder_descendants(child)


def cancel_folder(title, *, wayland_env=None):
    if wayland_env is None:
        window = x11_folder_window(title)
        subprocess.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=6)
        subprocess.run(["xdotool", "key", "--clearmodifiers", "Escape"], check=True, timeout=4)
        return
    window, _ = wayland_folder_window(title, wayland_env)
    pid = int(window["pid"])
    Atspi, dialog = folder_accessibility(pid, title)
    cancel = wait(lambda: next((node for node in folder_descendants(dialog)
                  if node.get_role() == Atspi.Role.PUSH_BUTTON and node.get_name() == "Cancel"
                  and node.get_state_set().contains(Atspi.StateType.SENSITIVE)), None), "native Cancel button")
    assert cancel.get_action_iface().do_action(0)
    wait(lambda: native["vim9_file_chooser"](Atspi, pid, closed=True, title=title), "native chooser cancellation")


def accept_folder(title, path, *, button, wayland_env=None):
    if wayland_env is None:
        accept_x11_folder(title, path, button=button)
        return
    window, ipc = wayland_folder_window(title, wayland_env)
    pid = int(window["pid"])
    Atspi, dialog = folder_accessibility(pid, title)
    home = wait(lambda: next((node for node in folder_descendants(dialog)
                if node.get_name() == "Home" and node.get_role() == Atspi.Role.LABEL
                and node.get_state_set().contains(Atspi.StateType.SHOWING)), None), "native chooser Home location")
    rect = home.get_component_iface().get_extents(Atspi.CoordType.WINDOW)
    outer, client = window["rect"], window["window_rect"]
    x = outer["x"] + client["x"] + rect.x + rect.width // 2
    y = outer["y"] + client["y"] + rect.y + rect.height // 2
    assert rect.width > 0 and rect.height > 0
    assert outer["x"] + client["x"] <= x < outer["x"] + client["x"] + client["width"]
    assert outer["y"] + client["y"] <= y < outer["y"] + client["y"] + client["height"]
    for command in [f"seat seat0 cursor set {x} {y}", "seat seat0 cursor press button1", "seat seat0 cursor release button1"]:
        subprocess.run(["swaymsg", "-s", str(ipc), command], env=wayland_env,
                       stdout=subprocess.DEVNULL, check=True, timeout=4)
    # An unmodified slash opens GTK's location field on Wayland. This avoids
    # Ctrl-key translation differences while retaining real compositor input.
    subprocess.run(["wtype", "/"], env=wayland_env, check=True, timeout=5)
    location = wait(lambda: next((node for node in folder_descendants(dialog)
                    if node.get_state_set().contains(Atspi.StateType.FOCUSED)
                    and node.get_state_set().contains(Atspi.StateType.EDITABLE)), None), "native location entry focus")
    assert Atspi.Text.get_text(location.get_text_iface(), 0, -1) == "/"
    subprocess.run(["wtype", str(path)[1:]], env=wayland_env, check=True, timeout=8)
    wait(lambda: Atspi.Text.get_text(location.get_text_iface(), 0, -1).rstrip("/") == str(path).rstrip("/"),
         "native folder chooser location differs from the fixture")
    accept = wait(lambda: next((node for node in folder_descendants(dialog)
                  if node.get_role() == Atspi.Role.PUSH_BUTTON and node.get_name() == button
                  and node.get_state_set().contains(Atspi.StateType.SENSITIVE)), None), f"native chooser {button}")
    assert accept.get_action_iface().do_action(0)
    wait(lambda: native["vim9_file_chooser"](Atspi, pid, closed=True, title=title), "native folder chooser acceptance")


def exercise_local_files(driver, owned, remote, choose, status_contains, *, wayland_env=None):
    project = owned / "local-managed-project"
    subtree = project / "local-tree"
    (subtree / "empty").mkdir(parents=True)
    data = bytes(range(256)) * 4097 + b"end\0\xff"
    (subtree / "payload.bin").write_bytes(data)
    (project / "note.txt").write_text("Local files project\n")

    def idle():
        return not driver.execute("return document.querySelector('#files-refresh').disabled")

    def active(label):
        return idle() and driver.execute("return document.querySelector('#files-source').textContent").startswith(label + " · ")

    def switch(prefix, active_label):
        wait(idle, "file project did not settle")
        position = driver.execute("""
            const projects = document.querySelector('#files-projects');
            return {current: projects.selectedIndex,
                target: Array.from(projects.options).findIndex(option=>option.textContent.startsWith(arguments[0]+' · '))};
        """, [prefix])
        assert abs(position["current"] - position["target"]) == 1 and position["target"] >= 0, position
        driver.type("#files-projects", "\ue015" if position["target"] > position["current"] else "\ue013")
        wait(lambda: active(active_label), f"file project {prefix} did not activate")

    wait(lambda: active("aether-qa"), "missing SSH project before local chooser")
    driver.click("#files-add")
    driver.click('#files-location option[value="local"]')
    wait(lambda: driver.execute("return document.querySelector('#files-host-field').hidden && document.querySelector('#files-root-field').hidden"),
         "local location did not switch to the native chooser")
    driver.click("#files-open")
    title = "Choose a local project folder"
    cancel_folder(title, wayland_env=wayland_env)
    wait(lambda: active("aether-qa"), "canceling the native chooser changed the active project")
    assert driver.execute("return document.querySelector('#files-projects').options.length") == 1
    driver.click("#files-open")
    accept_folder(title, project, button="Open", wayland_env=wayland_env)
    wait(lambda: active("Local"), "chosen local project did not open")
    choose("note.txt")
    driver.click("#files-preview")
    wait(lambda: driver.execute("return document.querySelector('#files-text').textContent") == "Local files project\n",
         "file preview used the wrong location")
    driver.click("#files-rename")
    assert driver.execute("return document.querySelector('#files-rename-confirm').disabled")
    driver.keys("\ue009", "\ue008", "p")  # Ctrl+Shift+P
    wait(lambda: driver.execute("""
        return document.activeElement.id === 'files-rename-name' &&
               document.querySelectorAll('dialog[open]').length === 1
    """), "command palette took over the rename dialog")
    driver.clear("#files-rename-name")
    driver.type("#files-rename-name", "bad/name")
    assert driver.execute("""
        return document.querySelector('#files-rename-confirm').disabled &&
               !!document.querySelector('#files-rename-error').textContent
    """)
    driver.clear("#files-rename-name")
    driver.type("#files-rename-name", "renamed.txt")
    driver.click("#files-rename-confirm")
    status_contains("Renamed 1 entry")
    assert not (project / "note.txt").exists() and (project / "renamed.txt").read_text() == "Local files project\n"

    choose("local-tree")
    driver.click("#files-copy")
    status_contains("Copied 1 entry")
    switch("SSH aether-qa", "aether-qa")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert (remote / "local-tree" / "payload.bin").read_bytes() == data
    assert (remote / "local-tree" / "empty").is_dir() and subtree.is_dir()

    choose("same.md")
    driver.click("#files-copy")
    status_contains("Copied 1 entry")
    switch("Local", "Local")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert (project / "same.md").read_bytes() == (remote / "same.md").read_bytes()
    choose("same.md")
    driver.click("#files-cut")
    status_contains("Cut 1 entry")
    choose("local-tree")
    driver.click("#files-enter")
    wait(lambda: active("Local") and driver.execute("return document.querySelector('#files-source').textContent.endsWith('/local-tree')"),
         "local project did not enter the folder")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert not (project / "same.md").exists() and (subtree / "same.md").is_file()
    choose("same.md")
    driver.click("#files-delete")
    wait(lambda: driver.execute("return document.activeElement.id === 'files-delete-cancel'"),
         "deletion did not default to Cancel")
    driver.keys("\ue004")
    wait(lambda: driver.execute("return document.activeElement.id === 'files-delete-description'"),
         "Tab did not reach the list of selected entries")
    assert driver.execute("return document.querySelector('#files-delete-description').textContent").splitlines()[-1] == '"same.md"'
    if wayland_env is not None:
        # WebKitWebDriver can send two Unidentified keydowns for Shift+Tab
        # on Wayland. Send the chord through this fixture's private seat.
        subprocess.run(["wtype", "-M", "shift", "-k", "Tab", "-m", "shift"],
                       env=wayland_env, check=True, timeout=7)
    else:
        driver.keys("\ue008", "\ue004")
    wait(lambda: driver.execute("return document.activeElement.id === 'files-delete-cancel'"),
         "Shift+Tab did not return to Cancel")
    driver.keys("\ue007")
    wait(lambda: driver.execute("return !document.querySelector('#files-delete-dialog').open"),
         "Cancel did not close the deletion review")
    assert (subtree / "same.md").is_file()
    driver.click("#files-delete")
    driver.click("#files-delete-confirm")
    status_contains("Deleted 1 entry")
    assert not (subtree / "same.md").exists() and (subtree / "payload.bin").read_bytes() == data
    exercise_local_terminal_here(driver, owned, project, subtree)
    wait(idle, "local file project did not settle")
    driver.click("#files-close")
    wait(lambda: active("aether-qa"), "closing local Files did not activate the remaining project")
    print(json.dumps({"case": "PRODUCT.LOCAL.FILES.NATIVE.001", "result": "passed",
                      "checks": ["native folder chooser", "scoped browse and preview", "rename",
                                 "directory copy Local to SSH", "file copy SSH to Local", "local cut and confirmed delete",
                                 "terminal here with and without a previous local tab"]}), flush=True)


def exercise_local_terminal_here(driver, owned, project, subtree):
    read_live_tabs = """
        const result = (() => { %s })();
        if (document.querySelector('#local-tabs').hidden) {
            result.tabs = [];
            result.current_tab = null;
        }
        return result;
    """ % native["READ"]

    def state():
        return driver.execute(read_live_tabs)

    def close_terminal(count):
        wait(lambda: driver.execute("return !document.querySelector('#close').disabled"),
             "the folder terminal could not be closed")
        before = state()
        driver.close_terminal(keyboard=True)
        def closed():
            report = state()
            return len(report["tabs"]) == count and report["status"].startswith("Terminal closed")
        try:
            wait(closed, f"closing the folder terminal did not leave {count} tabs")
        except AssertionError:
            status = ("tabs", "current_tab", "writable", "status")
            print(json.dumps({"terminal_here_close_before": {key: before[key] for key in status},
                              "terminal_here_close_after": {key: value for key, value in state().items() if key in status}}),
                  flush=True)
            raise

    def launch(expected, count):
        driver.click("#files-terminal-here")
        wait(lambda: len(state()["tabs"]) == count and state()["writable"],
             f"Terminal here did not open local tab {count}")
        receipt = owned / f"terminal-here-{count}"
        command = f'printf "%s\\n%s\\n" "$$" "$PWD" > {shlex.quote(str(receipt))}'
        driver.type("#input", command)
        driver.click("#send")
        def report():
            if receipt.is_file():
                text = receipt.read_text()
                if text.count("\n") == 2:
                    return text.splitlines()
        pid, cwd = wait(report, "the folder's terminal did not report its actual working directory")
        assert Path(cwd) == expected and pid.isdecimal(), (pid, cwd, expected)
        wait(lambda: state()["writable"] and not state()["draft"], "the new shell did not settle")
        return int(pid), state()["current_tab"]

    assert not state()["tabs"]
    first_pid, first_tab = launch(subtree, 1)
    driver.click("#files-parent")
    wait(lambda: driver.execute("""
        return !document.querySelector('#files-refresh').disabled &&
               document.querySelector('#files-path').value===arguments[0];
    """, [str(project)]), "local project did not return to its root")
    second_pid, second_tab = launch(project, 2)
    assert first_pid != second_pid and first_tab != second_tab
    exercise_local_terminal_follow(driver, owned, project, subtree, first_tab, second_tab)
    close_terminal(1)
    if state()["current_tab"] != first_tab or not state()["writable"]:
        native["click_tab"](driver, first_tab)
        wait(lambda: state()["current_tab"] == first_tab and state()["writable"], "the first folder terminal did not return")
    close_terminal(0)
    wait(lambda: not Path(f"/proc/{first_pid}").exists() and not Path(f"/proc/{second_pid}").exists(),
         "a folder terminal outlived its close")


def exercise_local_terminal_follow(driver, owned, project, subtree, first_tab, second_tab):
    outside = owned / "different shell directory 中文"
    outside.mkdir()
    (outside / "outside.txt").write_text("Outside the chosen project\n")

    def folder():
        return driver.execute("""
            const picker = document.querySelector('#files-projects');
            return {path: document.querySelector('#files-path').value, view: picker.value,
                projects: Array.from(picker.options, option => option.value),
                following: document.querySelector('#files-follow-terminal').checked,
                idle: !document.querySelector('#files-refresh').disabled};
        """)

    def show(path, view=None):
        def ready():
            current = folder()
            return current if current["idle"] and current["path"] == str(path) and (
                view is None or current["view"] == view) else None
        return wait(ready, f"Files did not show terminal directory {path.name!r}")

    def change_directory(path, *, forged=None):
        report = owned / f"follow-{path.name}.cwd"
        command = f'cd {shlex.quote(str(path))} && printf "%s\\n" "$PWD" > {shlex.quote(str(report))}'
        if forged is not None:
            command = f"printf '\\033]7;file://localhost%s\\007' {shlex.quote(quote(str(forged)))}; " + command
        wait(lambda: driver.execute(native["READ"])["writable"], "folder terminal is not writable")
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: report.is_file() and report.read_text() == str(path) + "\n", "the owned shell did not change directories")
        wait(lambda: driver.execute(native["READ"])["writable"], "the shell input did not settle")

    chosen = show(project)["view"]
    native["click_tab"](driver, first_tab)
    driver.type("#files-terminal-directory", "\ue007")
    show(subtree, chosen)
    driver.type("#files-follow-terminal", "\ue00d")
    wait(lambda: folder()["following"], "continuous terminal follow stayed off")
    native["click_tab"](driver, second_tab)
    # Selecting a tab returns to the terminal. The directory follower only
    # polls while Files is visible, so reopen its panel before reading it.
    driver.element_path("#files-path")
    show(project, chosen)
    change_directory(subtree, forged=outside)
    show(subtree, chosen)
    driver.type("#files-home", "\ue007")
    assert not show(project, chosen)["following"], "manual navigation did not pause follow"
    change_directory(outside)
    assert folder()["view"] == chosen and folder()["path"] == str(project)

    driver.type("#files-terminal-directory", "\ue007")
    detached = show(outside)
    assert detached["view"] != chosen and chosen in detached["projects"]
    assert driver.execute("return !!document.querySelector('#files-entries option[value=\"outside.txt\"]')")
    assert not driver.execute("return !!document.querySelector('#files-entries option[value=\"renamed.txt\"]')")
    driver.type("#files-close", "\ue007")
    show(project, chosen)
    print(json.dumps({"case": "PRODUCT.LOCAL.FILES.FOLLOW.NATIVE.001", "result": "passed",
                      "checks": ["kernel cwd over OSC 7", "explicit jump", "focused tab follow",
                                 "live directory change", "manual navigation pauses follow",
                                 "outside cwd has a separate project and preserves chosen root"]}), flush=True)


def exercise_directory_transfer(driver, local, project, downloads, choose, status_contains, wayland_env):
    name = "local folder transfer"
    source = local / name
    (source / "nested" / "empty").mkdir(parents=True)
    payload = bytes(range(256)) * 513 + b"partial tail\0\xff"
    data = source / "nested" / "data.bin"
    data.write_bytes(payload)
    data.chmod(0o640)
    (source / "linked data").symlink_to("nested/data.bin")
    remote = project / name

    driver.click("#files-upload-folder")
    accept_folder("Choose a folder to upload", source, button="Upload", wayland_env=wayland_env)
    status_contains("Created")
    assert (remote / "nested" / "empty").is_dir()
    assert (remote / "nested" / "data.bin").read_bytes() == payload
    assert (remote / "nested" / "data.bin").stat().st_mode & 0o777 == 0o640
    assert os.readlink(remote / "linked data") == "nested/data.bin"
    choose(name)
    driver.click("#files-download-folder")
    status_contains("Downloaded to")
    downloaded = downloads / name
    assert (downloaded / "nested" / "empty").is_dir()
    assert (downloaded / "nested" / "data.bin").read_bytes() == payload
    assert (downloaded / "nested" / "data.bin").stat().st_mode & 0o777 == 0o640
    assert os.readlink(downloaded / "linked data") == "nested/data.bin"
    (downloaded / "keep.txt").write_text("keep existing folder")
    driver.click("#files-download-folder")
    status_contains("already exists")
    assert (downloaded / "keep.txt").read_text() == "keep existing folder"
    assert not any(entry.name.startswith(".aether-folder-") for entry in downloads.iterdir())
    print(json.dumps({"case": "PRODUCT.REMOTE.FILES.DIRECTORY.NATIVE.001", "result": "passed",
                      "native_folder_chooser_upload": True,
                      "checks": ["recursive directory download", "empty directory", "binary file/mode", "safe link", "no overwrite"]}), flush=True)


def exercise_cross_host_files(driver, owned, source, choose, status_contains):
    destination = owned / "second-remote-project"
    destination.mkdir()
    name = "cross-host-中文.bin"
    cut_name = "cross-host-cut.txt"
    tree_name = "cross host tree"
    tree = source / tree_name
    payload = bytes(range(256)) * 8193 + b"end\0\xff"
    (source / name).write_bytes(payload)
    (source / cut_name).write_text("original cut payload\n")
    (destination / cut_name).write_text("preserve existing target\n")
    (tree / "inside" / "empty").mkdir(parents=True)
    (tree / "inside" / "data.bin").write_bytes(b"tree content\x00\xff")

    def idle():
        return driver.execute("return !document.querySelector('#files-refresh').disabled")

    def active(host):
        return idle() and driver.execute("return document.querySelector('#files-source').textContent").startswith(host + " · ")

    def switch(host):
        wait(idle, "the active file project did not settle")
        view = driver.execute("""
            return Array.from(document.querySelector('#files-projects').options)
                .find(option=>option.textContent.startsWith('SSH '+arguments[0]+' · '))?.value;
        """, [host])
        assert view
        driver.click(f'#files-projects option[value="{view}"]')
        wait(lambda: active(host), f"file project {host} did not activate")

    driver.click("#files-refresh")
    choose(name)
    driver.click("#files-copy")
    status_contains("Copied 1 entry")
    wait(idle, "source clipboard did not settle")
    driver.click("#files-add")
    driver.type("#files-host", "aether-qa-two")
    driver.type("#files-root", str(destination))
    driver.click("#files-open")
    wait(lambda: active("aether-qa-two"), "second authenticated file project did not open")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert (destination / name).read_bytes() == payload and (source / name).read_bytes() == payload

    switch("aether-qa")
    choose(cut_name)
    driver.click("#files-cut")
    status_contains("Cut 1 entry")
    switch("aether-qa-two")
    driver.click("#files-paste")
    status_contains("Pasted 0 entries")
    assert (source / cut_name).read_text() == "original cut payload\n"
    assert (destination / cut_name).read_text() == "preserve existing target\n"
    (destination / cut_name).unlink()
    wait(idle, "collision did not leave the destination available")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert not (source / cut_name).exists()
    assert (destination / cut_name).read_text() == "original cut payload\n"

    switch("aether-qa")
    choose(tree_name)
    driver.click("#files-cut")
    status_contains("Cut 1 entry")
    switch("aether-qa-two")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert not tree.exists()
    assert (destination / tree_name / "inside" / "empty").is_dir()
    assert (destination / tree_name / "inside" / "data.bin").read_bytes() == b"tree content\x00\xff"
    wait(idle, "the directory move did not settle")
    driver.click("#files-close")
    wait(lambda: active("aether-qa"), "closing the target did not restore the source project")
    print(json.dumps({"case": "PRODUCT.REMOTE.FILES.CROSS_HOST.NATIVE.001", "result": "passed",
                      "checks": ["two authenticated OpenSSH hosts", "streamed binary copy", "cut collision and retry",
                                 "cross-host directory cut after publication", "source restored after target close"]}), flush=True)


def exercise_file_management(driver, project, choose, status_contains):
    """Mutate only the disposable remote-project fixture through its normal UI."""
    destination = project / "new-folder"
    (project / "copy-tree" / "nested" / "empty").mkdir(parents=True)
    (project / "copy-tree" / "nested" / "payload.txt").write_bytes(b"directory payload\x00\xff")
    (project / "move-tree" / "nested").mkdir(parents=True)
    (project / "move-tree" / "nested" / "payload.txt").write_text("move directory payload\n")
    for name in ["copy-ok.txt", "copy-collision.txt", "move-ok.txt", "move-collision.txt", ".hidden.txt"]:
        (project / name).write_text("source " + name)
    for name in ["copy-collision.txt", "move-collision.txt"]:
        (destination / name).write_text("preserve destination " + name)

    def value(selector):
        return driver.execute("return document.querySelector(arguments[0]).value", [selector])
    def names():
        return driver.execute("return Array.from(document.querySelector('#files-entries').options,o=>o.value)")
    def idle():
        return not driver.execute("return document.querySelector('#files-refresh').disabled")
    def refresh():
        wait(idle, "file browser did not settle")
        driver.click("#files-refresh")
        wait(idle, "file refresh did not settle")
    def single_failure():
        wait(lambda: idle() and driver.execute("return document.querySelector('#files-status').textContent"), "SSH management failure receipt")
        message = driver.execute("return document.querySelector('#files-status').textContent")
        assert not message.startswith(("Created ", "Renamed ", "Pasted ")), message
    def select_many(wanted):
        current = driver.execute("return Array.from(document.querySelector('#files-entries').selectedOptions,o=>o.value)")
        for name in current:
            if name not in wanted:
                driver.click(f'#files-entries option[value="{name}"]')
        for name in wanted:
            if name not in current:
                driver.click(f'#files-entries option[value="{name}"]')
        assert set(driver.execute("return Array.from(document.querySelector('#files-entries').selectedOptions,o=>o.value)")) == set(wanted)
    def location(relative):
        expected = str(project / relative) if relative else str(project)
        wait(lambda: value("#files-path") == expected and idle(), "SSH folder " + relative)
    def root():
        driver.click("#files-home")
        location("")
    def enter_destination():
        choose("new-folder")
        driver.click("#files-enter")
        location("new-folder")
    def name_input(name):
        driver.clear("#files-name")
        driver.type("#files-name", name)
    def rename(name, confirm=True):
        driver.click("#files-rename")
        wait(lambda: driver.execute("return document.querySelector('#files-rename-dialog').open"), "rename dialog")
        driver.clear("#files-rename-name")
        driver.type("#files-rename-name", name)
        driver.click("#files-rename-confirm" if confirm else "#files-rename-cancel")
        wait(lambda: not driver.execute("return document.querySelector('#files-rename-dialog').open"), "rename dialog retirement")
    def delete(confirm):
        driver.click("#files-delete")
        wait(lambda: driver.execute("return document.querySelector('#files-delete-dialog').open"), "delete dialog")
        driver.click("#files-delete-confirm" if confirm else "#files-delete-cancel")
        wait(lambda: not driver.execute("return document.querySelector('#files-delete-dialog').open"), "delete dialog retirement")

    refresh()
    wait(lambda: "copy-tree" in names(), "management fixture refresh")
    name_input("created.txt")
    driver.click("#files-new-file")
    status_contains("Created 1 entry")
    assert (project / "created.txt").read_bytes() == b""
    (project / "created.txt").write_text("preserve created payload")
    refresh()
    name_input("created.txt")
    driver.click("#files-new-file")
    single_failure()
    assert (project / "created.txt").read_text() == "preserve created payload"
    choose("created.txt")
    rename("same.md")
    single_failure()
    assert (project / "created.txt").read_text() == "preserve created payload"
    assert (project / "same.md").read_text() == "New revision\n"
    choose("created.txt")
    rename("cancelled-name.txt", False)
    assert (project / "created.txt").is_file() and not (project / "cancelled-name.txt").exists()
    # A failed staged mutation explicitly asks for a new source stamp.
    refresh()
    choose("created.txt")
    rename("renamed.txt")
    status_contains("Renamed 1 entry")
    assert not (project / "created.txt").exists()
    assert (project / "renamed.txt").read_text() == "preserve created payload"
    choose("renamed.txt")
    delete(False)
    assert (project / "renamed.txt").is_file()
    delete(True)
    status_contains("Deleted 1 entry")
    assert not (project / "renamed.txt").exists()

    choose("copy-tree")
    driver.click("#files-copy")
    status_contains("Copied 1 entry")
    enter_destination()
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert (project / "copy-tree" / "nested" / "payload.txt").read_bytes() == b"directory payload\x00\xff"
    assert (destination / "copy-tree" / "nested" / "payload.txt").read_bytes() == b"directory payload\x00\xff"
    assert (destination / "copy-tree" / "nested" / "empty").is_dir()
    root()
    select_many(["copy-ok.txt", "copy-collision.txt"])
    driver.click("#files-copy")
    status_contains("Copied 2 entries")
    enter_destination()
    driver.click("#files-paste")
    status_contains("1 failed")
    assert (destination / "copy-ok.txt").read_text() == "source copy-ok.txt"
    assert (destination / "copy-collision.txt").read_text() == "preserve destination copy-collision.txt"
    assert (project / "copy-ok.txt").is_file() and (project / "copy-collision.txt").is_file()
    root()
    choose("move-tree")
    driver.click("#files-cut")
    status_contains("Cut 1 entry")
    enter_destination()
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert not (project / "move-tree").exists()
    assert (destination / "move-tree" / "nested" / "payload.txt").read_text() == "move directory payload\n"
    root()
    select_many(["move-ok.txt", "move-collision.txt"])
    driver.click("#files-cut")
    status_contains("Cut 2 entries")
    enter_destination()
    driver.click("#files-paste")
    status_contains("1 failed")
    assert not (project / "move-ok.txt").exists()
    assert (project / "move-collision.txt").read_text() == "source move-collision.txt"
    assert (destination / "move-collision.txt").read_text() == "preserve destination move-collision.txt"
    choose("move-collision.txt")
    delete(True)
    status_contains("Deleted 1 entry")
    driver.click("#files-paste")
    status_contains("Pasted 1 entry")
    assert not (project / "move-collision.txt").exists()
    assert (destination / "move-collision.txt").read_text() == "source move-collision.txt"
    choose("move-tree")
    delete(True)
    status_contains("Deleted 1 entry")
    assert not (destination / "move-tree").exists()

    driver.click("#files-parent")
    location("")
    driver.click("#files-back")
    location("new-folder")
    driver.click("#files-forward")
    location("")
    driver.clear("#files-path")
    driver.type("#files-path", str(destination))
    driver.click("#files-go-button")
    location("new-folder")
    root()
    if driver.execute("return document.querySelector('#files-hidden').checked"):
        driver.click("#files-hidden")
    assert ".hidden.txt" not in names()
    driver.click("#files-hidden")
    wait(lambda: ".hidden.txt" in names(), "hidden-file visibility")
    driver.type("#files-filter", "COPY-")
    assert names() and all("copy-" in name.lower() for name in names())
    # WebKit WebDriver's element-clear omits input events, and Ctrl-selection
    # translation differs on Wayland. Use End/Backspace as real editing keys.
    filter_text = value("#files-filter")
    driver.type("#files-filter", "\ue010" + "\ue003" * len(filter_text))
    wait(lambda: "same.md" in names(), "cleared filename filter")
    choose("same.md")
    driver.click("#files-preview")
    wait(lambda: driver.execute("return document.querySelector('#files-text').textContent") == "New revision\n", "preview after management")
    print(json.dumps({"case": "PRODUCT.REMOTE.FILES.MANAGEMENT.NATIVE.001", "result": "passed",
          "checks": ["no-replace file creation", "no-replace and cancel rename", "cancel and confirm deletion",
                     "recursive binary directory copy", "recursive directory cut", "copy partial collision",
                     "cut partial collision and retry", "recursive delete", "back/forward/path/root navigation",
                     "hidden files and case-insensitive name filter", "preview after management"]}), flush=True)


def exercise_file_streaming(driver, project, local, downloads, choose, status_contains):
    def idle():
        return driver.execute("return !document.querySelector('#files-refresh').disabled")

    def refresh():
        wait(idle, "SSH Files did not become idle")
        driver.click("#files-refresh")
        wait(idle, "SSH folder refresh did not settle")

    def upload(path):
        wait(idle, "SSH Files is busy before upload")
        driver.type("#files-local", str(path))
        driver.click("#files-upload")

    def completion(message, timeout):
        def finished():
            if not idle():
                return False
            status = driver.execute("return document.querySelector('#files-status').textContent")
            assert message in status, status
            return True
        wait(finished, f"SSH transfer did not report {message!r}", timeout=timeout)

    def active(direction, total):
        return driver.execute("""
            const panel = document.getElementById('files-transfer');
            const bar = document.getElementById('files-transfer-progress');
            const caption = document.getElementById('files-transfer-message');
            const cancel = document.getElementById('files-transfer-cancel');
            return !panel.hidden && !cancel.disabled && bar.max === arguments[1] &&
                bar.value > 0 && bar.value < bar.max && caption.textContent.startsWith(arguments[0]);
        """, [direction, total])

    def digest(path):
        sha = hashlib.sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(256 * 1024):
                sha.update(chunk)
        return sha.hexdigest()

    assert driver.execute("return document.querySelector('#files-transfer-limit').textContent") == "512 MiB"
    large = local / "stream-中文.bin"
    stream_size = int(os.environ.get("AETHER_TEST_STREAM_BYTES", str(2 * 1024 * 1024 + 19)))
    assert 1024 * 1024 < stream_size <= 512 * 1024 * 1024
    block = bytes(range(256)) * 1024
    with large.open("wb") as stream:
        for _ in range(stream_size // len(block)):
            stream.write(block)
        stream.write(block[:stream_size % len(block)])
    expected = digest(large)
    remote = project / large.name
    saved = downloads / large.name
    transfer_timeout = 600 if stream_size > 32 * 1024 * 1024 else 30
    upload(large)
    completion("Created", transfer_timeout)
    assert remote.stat().st_size == large.stat().st_size and digest(remote) == expected
    choose(large.name)
    driver.click("#files-download")
    completion("Downloaded to", transfer_timeout)
    assert saved.stat().st_size == large.stat().st_size and digest(saved) == expected

    saved.write_bytes(b"preserve local destination")
    choose(large.name)
    driver.click("#files-download")
    wait(lambda: idle() and "exist" in driver.execute("return document.querySelector('#files-status').textContent").lower(),
         "existing local download was not reported")
    assert saved.read_bytes() == b"preserve local destination"

    cancel_size = 112 * 1024 * 1024
    upload_source = local / "cancel-upload.bin"
    with upload_source.open("wb") as stream:
        stream.truncate(cancel_size)
    before_upload = {path.name for path in project.iterdir()}
    upload(upload_source)
    wait(lambda: active("Uploading", cancel_size), "upload progress did not become visible")
    assert not (project / upload_source.name).exists(), "incomplete upload published a target"
    driver.click("#files-transfer-cancel")
    status_contains("Transfer canceled")
    assert {path.name for path in project.iterdir()} == before_upload, "upload staging survived cancellation"

    download_source = project / "cancel-download.bin"
    with download_source.open("wb") as stream:
        stream.truncate(cancel_size)
    before_download = {path.name for path in downloads.iterdir()}
    refresh()
    choose(download_source.name)
    driver.click("#files-download")
    wait(lambda: active("Downloading", cancel_size), "download progress did not become visible")
    assert not (downloads / download_source.name).exists(), "incomplete download published a target"
    driver.click("#files-transfer-cancel")
    status_contains("Transfer canceled")
    assert {path.name for path in downloads.iterdir()} == before_download, "download staging survived cancellation"

    reload_source = local / "reload-upload.bin"
    with reload_source.open("wb") as stream:
        stream.truncate(cancel_size)
    before_reload = {path.name for path in project.iterdir()}
    upload(reload_source)
    wait(lambda: active("Uploading", cancel_size), "upload did not start before reload")
    driver.command("POST", "/refresh", {})
    wait(lambda: native["opened_page"](driver) and driver.execute("""
        return !document.querySelector('#files-browser').hidden &&
               !document.querySelector('#files-refresh').disabled;
    """), "renderer did not recover the SSH project")
    if not driver.execute("return document.querySelector('#ssh-files').open"):
        driver.click("#ssh-files > summary")
    assert {path.name for path in project.iterdir()} == before_reload, "upload staging survived renderer reload"

    too_large = local / "above-transfer-limit.bin"
    with too_large.open("wb") as stream:
        stream.truncate(512 * 1024 * 1024 + 1)
    upload(too_large)
    status_contains("up to 512 MiB")
    assert {path.name for path in project.iterdir()} == before_reload, "oversized upload changed the project"
    too_large_remote = project / too_large.name
    with too_large_remote.open("wb") as stream:
        stream.truncate(too_large.stat().st_size)
    refresh()
    choose(too_large_remote.name)
    driver.click("#files-download")
    status_contains("exceeds 512 MiB")
    assert {path.name for path in downloads.iterdir()} == before_download, "oversized download changed Downloads"

    empty = local / "empty-roundtrip.bin"
    empty.touch()
    upload(empty)
    status_contains("Created")
    assert (project / empty.name).stat().st_size == 0
    choose(empty.name)
    driver.click("#files-download")
    status_contains("Downloaded to")
    assert (downloads / empty.name).stat().st_size == 0
    print(json.dumps({"case": "PRODUCT.REMOTE.FILES.STREAM.NATIVE.001", "result": "passed",
                      "streamed_bytes": large.stat().st_size, "sha256": expected, "cancel_total": cancel_size,
                      "checks": ["large binary upload/download", "same-name download preserved",
                                 "upload and download progress", "cancel leaves no staging or destination",
                                 "renderer reload retires an upload", "files above 512 MiB refused without staging",
                                 "empty file round trip after cancel"]}), flush=True)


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
            const scrollport = document.querySelector('#preview-body-scroll');
            const mark = body.querySelector('mark');
            const top = scrollport.getBoundingClientRect().top + scrollport.clientTop;
            const bottom = top + scrollport.clientHeight;
            const box = mark?.getBoundingClientRect();
            return {open: !panel.hidden, source: body.textContent,
                    mark: mark?.textContent ?? null, scroll: scrollport.scrollTop,
                    panel_height: [panel.clientHeight, panel.scrollHeight],
                    viewport_height: [scrollport.clientHeight, scrollport.scrollHeight],
                    viewport_bounds: [top, bottom],
                    mark_bounds: box ? [box.top, box.bottom] : null,
                    outer: [document.scrollingElement.scrollLeft, document.scrollingElement.scrollTop],
                    focused: document.activeElement?.id,
                    query_exact: query.value === arguments[0],
                    query_empty: query.value === '',
                    next_enabled: !document.querySelector('#preview-source-next').disabled,
                    status: document.querySelector('#preview-source-find-status').textContent,
                    keys: window.aetherSourceFindKeys ?? [],
                    visible: !!box && box.top >= top && box.bottom <= bottom};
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
    assert before["viewport_height"][1] > before["viewport_height"][0] > 0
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

    def cleared_find():
        current = view()
        return (current["open"] and current["query_empty"] and current["mark"] is None
                and current["focused"] == "preview-source")

    wait(cleared_find, "Escape did not clear Find and return focus to the source")
    driver.type("#preview-source", "\ue00c")
    wait(lambda: not view()["open"], "Escape did not close the focused source preview")
    assert view()["focused"] == "preview-show"
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.SOURCE_FIND",
                      "offscreen_line": 142, "visible_mark": True,
                      "outer_scroll_unchanged": True, "escape_cleared_find": True,
                      "escape_closed": True}), flush=True)

    driver.click("#preview-show")
    wait(lambda: view()["open"] and target in view()["source"],
         "could not reopen the source preview for the Find shortcut")
    driver.click("#preview-source")
    wait(lambda: view()["focused"] == "preview-source", "source text did not receive focus")
    driver.execute("""
        const port = document.querySelector('#preview-body-scroll');
        port.scrollTop = Math.floor((port.scrollHeight - port.clientHeight) / 2);
    """)
    reading_position = view()
    assert reading_position["scroll"] > 0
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
        focused = view()
        assert focused["scroll"] == reading_position["scroll"] and focused["outer"] == reading_position["outer"]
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
                    font: parseFloat(getComputedStyle(pane).fontSize),
                    codeFont: parseFloat(getComputedStyle(pane.querySelector('pre') ?? pane).fontSize),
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
    driver.click("#preview-font-inc")
    enlarged = view()
    assert enlarged["font"] > formatted["font"] and enlarged["codeFont"] > formatted["codeFont"]
    driver.click("#preview-font-dec")
    assert view()["font"] == formatted["font"]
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
                    query:el('query').value, row:el('row').textContent, coverage:el('coverage').textContent,
                    open:!el('document').hidden, busy:el('refresh').disabled,
                    next:!el('next').disabled, more:!el('more').hidden,
                    connectReady:!el('connect').hidden && !el('host-id').disabled
                        && !el('open').disabled && el('disconnect').disabled};
        """)
    def disconnected():
        current = state()
        return (current["connectReady"] and len(current["options"]) == 1
                and not any(current[key] for key in ("source", "open", "text", "query", "row", "anchor", "hits", "coverage")))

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


def exercise_mixed_terminal_tabs(driver, owned):
    def stage():
        return driver.execute("""
            const result = (() => { %s })();
            result.remote = document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent;
            return result;
        """ % native["READ"])

    def selected(alias):
        current = stage()
        return current["writable"] and (current["remote"] or None) == alias

    def open_remote(alias):
        wait(lambda: driver.execute("return !document.querySelector('#new-ssh-tab').disabled"), "New SSH tab is disabled")
        driver.type("#new-ssh-tab", "\ue007")
        driver.clear("#ssh-terminal-host")
        driver.type("#ssh-terminal-host", alias)
        driver.type("#open-ssh", "\ue007")
        wait(lambda: selected(alias), f"SSH tab {alias} was not activated")

    def send_receipt(name):
        receipt = owned / (name + ".pid")
        driver.type("#input", f'printf "%s\\n" "$$" > {shlex.quote(str(receipt))}')
        driver.type("#send", "\ue007")
        wait(lambda: receipt.is_file() and receipt.read_text().strip().isdigit(), f"missing shell receipt {name}")
        wait(lambda: stage()["writable"] and not stage()["draft"], "shell input did not settle")
        return native["shell_identity"](receipt)

    def show_remote(alias):
        selector = driver.execute("""
            const tab = Array.from(document.querySelectorAll('#ssh-view-tab-list button')).find(tab => tab.textContent === arguments[0]);
            return tab ? '#ssh-view-tab-list [data-ssh-view="' + tab.dataset.sshView + '"]' : null;
        """, [alias])
        assert selector
        driver.type(selector, "\ue007")
        wait(lambda: selected(alias), f"the SSH shell on {alias} did not return")

    def close_current(identity):
        driver.close_terminal(keyboard=True)
        pid, birth = identity
        wait(lambda: native["birth"](pid) != birth, "the selected PTY was not reaped")
        wait(lambda: stage()["status"].startswith("Terminal closed"), "the closed view was not retired")

    driver.type("#open", "\ue007")
    wait(lambda: selected(None), "the local shell did not open")
    local = send_receipt("mixed-local-before")
    open_remote("aether-qa")
    first = send_receipt("mixed-ssh-first-before")
    forbidden = owned / "mixed-draft-must-not-submit"
    draft = "touch " + shlex.quote(str(forbidden))
    driver.type("#input", draft)
    open_remote("aether-qa-two")
    second = send_receipt("mixed-ssh-second-before")
    assert len({local, first, second}) == 3

    catalog = json.loads((owned / "data" / "local.jterm.frame-lab" / "ssh-terminals" / "sessions.json").read_text())
    remote_targets = [item["target"] for item in catalog["shells"]]
    assert len(remote_targets) == 2 and [item["epoch"] for item in remote_targets] == [1, 1]
    assert remote_targets[0]["session"] != remote_targets[1]["session"]

    driver.type("#return-to-local-view", "\ue007")
    wait(lambda: selected(None), "the local shell did not return from SSH")
    assert send_receipt("mixed-local-after") == local
    show_remote("aether-qa")
    assert stage()["draft"] == draft and not forbidden.exists()
    driver.clear("#input")
    assert send_receipt("mixed-ssh-first-after") == first
    show_remote("aether-qa-two")
    assert send_receipt("mixed-ssh-second-after") == second
    close_current(second)
    assert native["birth"](first[0]) == first[1] and native["birth"](local[0]) == local[1]
    show_remote("aether-qa")
    close_current(first)
    assert native["birth"](local[0]) == local[1]
    wait(lambda: len(stage()["tabs"]) == 1, "the retained local shell disappeared")
    native["click_tab"](driver, stage()["tabs"][0])
    wait(lambda: selected(None), "the last retained local shell did not return")
    assert send_receipt("mixed-local-last") == local and not forbidden.exists()
    close_current(local)
    print(json.dumps({"case": "PRODUCT.MIXED.TERMINAL.TABS.NATIVE.001", "result": "passed",
                      "checks": ["local and two authenticated SSH PTYs", "same numeric remote epoch",
                                 "read and write each original PTY after switching", "SSH draft isolation",
                                 "targeted close and reap"]}), flush=True)


def exercise(app, helper, backend, compositor_libraries, terminal_only=False, use_runner_config=False,
             files_only=False, file_protocol=4, mixed_only=False, ssh_clipboard_output=None,
             terminal_flow=None, accessibility=False, ssh_gate=None):
    managed_terminal = mixed_only or terminal_flow is not None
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
        terminal_socket = owned / "terminal-one.sock"
        if managed_terminal or ssh_clipboard_output:
            start([helper, "serve", terminal_socket], "terminal-one.log")
            wait(terminal_socket.is_socket, "first terminal supervisor")
        if managed_terminal:
            config.write_text(config.read_text().replace(f"SetEnv JTERM_WORKSPACE_STATE_DIR={state}\n",
                f"SetEnv JTERM_WORKSPACE_STATE_DIR={state} AETHER_TEST_TERMINAL_SOCKET={terminal_socket}\n"))
        if ssh_gate is not None:
            # Only the two throwaway daemons get the test's receiver barrier.
            with config.open("a") as server:
                server.write("ForceCommand " + shlex.join([
                    "/usr/bin/python3", "-B", str(ssh_gate), "--gate", str(owned)]) + "\n")
        daemon = start(["/usr/sbin/sshd", "-D", "-e", "-f", config], "sshd.log")
        wait(lambda: (owned / "sshd.pid").is_file() or daemon.poll() is not None, "private sshd")
        if file_protocol == 4 and not terminal_only and not ssh_clipboard_output:
            host_key_two = owned / "host-key-two"
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", host_key_two], check=True)
            port_two = port()
            with (ssh / "known_hosts").open("a") as hosts:
                hosts.write(f"[127.0.0.1]:{port_two} " + host_key_two.with_suffix(".pub").read_text())
            client_config = ssh / "config"
            existing_config = client_config.read_text()
            with client_config.open("a") as hosts:
                hosts.write(existing_config.replace("aether-qa", "aether-qa-two").replace(f"Port {ssh_port}", f"Port {port_two}"))
            config_two = owned / "sshd-two.conf"
            server = config.read_text().replace(f"Port {ssh_port}", f"Port {port_two}")
            server = server.replace(f"HostKey {host_key}\n", f"HostKey {host_key_two}\n").replace("/sshd.pid", "/sshd-two.pid")
            if managed_terminal:
                other_socket = owned / "terminal-two.sock"
                start([helper, "serve", other_socket], "terminal-two.log")
                wait(other_socket.is_socket, "second terminal supervisor")
                server = server.replace(str(terminal_socket), str(other_socket))
            config_two.write_text(server)
            daemon_two = start(["/usr/sbin/sshd", "-D", "-e", "-f", config_two], "sshd-two.log")
            wait(lambda: (owned / "sshd-two.pid").is_file() or daemon_two.poll() is not None, "second private sshd")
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
        if file_protocol == 4 and not terminal_only and not ssh_clipboard_output:
            subprocess.run([*wrap, "/usr/bin/ssh", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "aether-qa-two", "true"],
                           check=True, timeout=10)
        if terminal_only:
            script = Path(__file__).with_name("test-ssh-terminal-webview.py").resolve()
            subprocess.run([*wrap, sys.executable, "-B", script, app, "aether-qa", helper, "--profile-port", str(ssh_port)],
                           check=True, timeout=180)
            return
        if ssh_clipboard_output:
            script = Path(__file__).with_name("test-terminal-clipboard-webkit.py").resolve()
            digest = subprocess.check_output(["sha256sum", app], text=True).split()[0]
            subprocess.run([*wrap, sys.executable, "-B", script, app, "--sha256", digest,
                            "--backend", backend, "--output", ssh_clipboard_output.absolute(),
                            "--ssh-destination", "aether-qa", "--ssh-helper", helper,
                            "--ssh-socket", terminal_socket], check=True, timeout=180)
            return
        if not files_only and not managed_terminal:
            remote_env = os.environ | {"JTERM_WORKSPACE_STATE_DIR": str(state)}
            host = start([app, "--jterm-session-host"], "host.log", remote_env)
            store = state / "run" / "host.sock"
            wait(lambda: store.is_socket() or host.poll() is not None, "remote Workspace daemon")
            host_id = subprocess.check_output([app, "--jterm-workspace-host-id"], env=remote_env, text=True).strip()

        env = os.environ | {"AETHER_AGENT_WORKSPACE": "0", "AETHER_STARTUP": "welcome", "TAURI_WEBVIEW_AUTOMATION": "true", "GDK_BACKEND": backend,
                            "LIBGL_ALWAYS_SOFTWARE": "1", "AETHER_SSH_TERMINAL_HELPER": str(helper),
                            "JTERM_WORKSPACE_STATE_DIR": str(owned / "local-state")}
        if ssh_gate is not None and backend == "x11":
            env.pop("WAYLAND_DISPLAY", None)
        if managed_terminal:
            wrapper = owned / "terminal-helper"
            executable = shlex.quote(str(helper))
            wrapper.write_text(f'#!/bin/sh\nif [ "$1" = stdio ]; then\n'
                               f'    exec {executable} "$1" "$AETHER_TEST_TERMINAL_SOCKET"\n'
                               f'fi\nexec {executable} "$@"\n')
            wrapper.chmod(0o700)
            env["AETHER_SSH_TERMINAL_HELPER"] = str(wrapper)
            env.pop("AETHER_SSH_TERMINAL_SOCKET", None)
        if accessibility or (file_protocol == 4 and not managed_terminal):
            env["AT_SPI_BUS_ADDRESS"] = os.environ["AT_SPI_BUS_ADDRESS"] = native["private_accessibility_address"]()
            env["NO_AT_BRIDGE"] = "0"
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
            if terminal_flow is not None:
                terminal_flow(driver, owned)
                return
            if mixed_only:
                exercise_mixed_terminal_tabs(driver, owned)
                return
            exercise_files(driver, owned, wayland_env=env if backend == "wayland" else None, files_only=files_only, file_protocol=file_protocol)
            if not files_only:
                exercise_workspace(driver, app, host_id, store)
            def digest(path):
                sha = hashlib.sha256()
                with path.open("rb") as content:
                    for chunk in iter(lambda: content.read(1024 * 1024), b""):
                        sha.update(chunk)
                return sha.hexdigest()
            print(json.dumps({"case": "PRODUCT.REMOTE.FILES.NATIVE.001" if files_only else "PRODUCT.REMOTE.001.NATIVE.001", "backend": backend, "result": "passed",
                              "desktop_sha256": digest(app), "helper_sha256": digest(helper)}), flush=True)
        except Exception:
            print(driver.execute("return {status:['files-status','rws-status','rws-source'].map(id=>document.getElementById(id).textContent),filter:document.querySelector('#files-filter').value,focused:document.activeElement?.id,names:Array.from(document.querySelector('#files-entries').options,o=>o.value)}"), flush=True)
            print((owned / "sshd.log").read_text()[-2000:], flush=True)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    legacy = parser.add_mutually_exclusive_group()
    legacy.add_argument("--legacy-files", action="store_const", const=1, default=4, dest="file_protocol",
                        help="verify the v1 file helper fallback; implies --files-only")
    legacy.add_argument("--legacy-managed-files", action="store_const", const=2, dest="file_protocol",
                        help="verify the v2 management helper fallback; implies --files-only")
    legacy.add_argument("--legacy-stream-files", action="store_const", const=3, dest="file_protocol",
                        help="verify the v3 file streaming helper fallback; implies --files-only")
    parser.add_argument("--files-only", action="store_true", help="exercise SSH file reads, transfers and management without Workspace/local preview journeys")
    parser.add_argument("--interactive-terminal", action="store_true",
                        help="exercise the SSH terminal and reconnect over a private X11 display")
    parser.add_argument("--mixed-terminal-tabs", action="store_true", help="exercise local and two SSH shells in the same window")
    parser.add_argument("--ssh-clipboard", type=Path, metavar="OUTPUT", help="exercise SSH clipboard consent with an owned SSH host")
    parser.add_argument("--runner-ssh-config", action="store_true",
                        help="use an empty SSH configuration slot in the disposable runner account")
    args = parser.parse_args()
    files_only = args.files_only or args.file_protocol != 4
    if files_only and args.interactive_terminal:
        parser.error("--files-only and --interactive-terminal select different journeys")
    if args.interactive_terminal and args.backend != "x11":
        parser.error("--interactive-terminal uses a private X11 display")
    if sum(map(bool, (files_only, args.interactive_terminal, args.mixed_terminal_tabs, args.ssh_clipboard))) > 1:
        parser.error("the file, terminal, mixed tabs and clipboard modes select separate journeys")
    exercise(args.aether.resolve(strict=True), args.helper.resolve(strict=True), args.backend,
             args.compositor_libraries, args.interactive_terminal, args.runner_ssh_config, files_only,
             args.file_protocol, args.mixed_terminal_tabs, args.ssh_clipboard)
