#!/usr/bin/env python3
"""Exercise Files against the working directory of a managed SSH PTY."""
import argparse
import json
import runpy
import shlex
from pathlib import Path
from urllib.parse import quote

shared = runpy.run_path(str(Path(__file__).with_name("test-remote-project-webkit.py")))
native = shared["native"]
wait = shared["wait"]


def exercise_follow(driver, owned, *, legacy_helper=False):
    manual = owned / "manual-ssh-files"
    origin = owned / "observed ssh files 中文"
    child = origin / "child"
    changed = owned / "another-cwd"
    other = owned / "other-host-cwd"
    decoy = owned / "reported-by-osc-only"
    for path in (manual, child, changed, other, decoy):
        path.mkdir(parents=True)
    payload = bytes(range(256)) * 129 + b"\x00observed\xff"
    (child / "scoped.bin").write_bytes(payload)
    (origin / "origin.txt").write_text("first remote PTY\n")
    (changed / "changed.txt").write_text("a different working directory\n")
    (other / "other.txt").write_text("second remote PTY\n")
    (decoy / "decoy.txt").write_text("untrusted OSC path\n")
    (manual / "manual.txt").write_text("an independent Files project\n")

    def files():
        return driver.execute("""
            const picker = document.querySelector('#files-projects');
            return {
                path: document.querySelector('#files-path').value,
                view: picker.value,
                projects: Array.from(picker.options, option => option.value),
                entries: Array.from(document.querySelector('#files-entries').options, option => option.value),
                selected: Array.from(document.querySelector('#files-entries').selectedOptions, option => option.value),
                following: document.querySelector('#files-follow-terminal').checked,
                idle: !document.querySelector('#files-refresh').disabled,
                status: document.querySelector('#files-status').textContent,
            };
        """)

    def show(path, view=None, entry=None):
        def ready():
            current = files()
            if (current["idle"] and current["path"] == str(path)
                    and (view is None or current["view"] == view)
                    and (entry is None or entry in current["entries"])):
                return current
            return None
        try:
            return wait(ready, f"Files did not list {path.name!r}")
        except AssertionError as error:
            raise AssertionError(f"Expected Files path {path}, observed {files()}") from error

    def selected(alias):
        label = driver.execute("return document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent")
        return label == alias and driver.execute(native["READ"])["writable"]

    def show_terminal():
        # Files owns the center and makes the entire terminal toolbar inert,
        # including New tab before the very first local session.
        if driver.execute("return document.querySelector('.terminal-toolbar').inert"):
            driver.click("#terminal-tab")
            wait(lambda: driver.execute("return !document.querySelector('.terminal-toolbar').inert"),
                 "Files kept the terminal toolbar inactive after returning to the terminal")

    def open_remote(alias):
        show_terminal()
        wait(lambda: driver.execute("return !document.querySelector('#new-ssh-tab').disabled"), "New SSH tab is disabled")
        driver.type("#new-ssh-tab", "\ue007")
        driver.clear("#ssh-terminal-host")
        driver.type("#ssh-terminal-host", alias)
        driver.type("#open-ssh", "\ue007")
        wait(lambda: selected(alias), f"SSH tab {alias} could not be activated")

    def change_directory(path, *, forge_osc=False):
        # Send through the separate Session controls inspector. Keep Files
        # visible during continuous follow, which pauses while it is hidden.
        receipt = owned / f"{path.name}.cwd"
        command = f'cd {shlex.quote(str(path))} && pwd -P > {shlex.quote(str(receipt))}'
        if forge_osc:
            command += f" && printf '\\033]7;file://localhost%s\\007' {shlex.quote(quote(str(decoy)))}"
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: receipt.is_file() and receipt.read_text().strip() == str(path), "The remote PTY did not change directories")
        wait(lambda: driver.execute(native["READ"])["writable"], "The remote input did not settle")

    def go_to_terminal():
        wait(lambda: driver.execute("return !document.querySelector('#files-terminal-directory').disabled"),
             "Go to terminal directory is disabled")
        driver.type("#files-terminal-directory", "\ue007")

    driver.click("#ssh-files > summary")
    driver.type("#files-host", "aether-qa-two")
    driver.type("#files-root", str(manual))
    driver.type("#files-open", "\ue007")
    manual_view = show(manual, entry="manual.txt")["view"]

    show_terminal()
    wait(lambda: driver.execute("return !document.querySelector('#open').disabled"), "New local tab is disabled")
    driver.type("#open", "\ue007")
    wait(lambda: driver.execute(native["READ"])["writable"], "The first local terminal did not start")
    open_remote("aether-qa")
    change_directory(origin, forge_osc=True)
    go_to_terminal()
    if legacy_helper:
        wait(lambda: "Update the SSH terminal owner" in files()["status"], "Legacy owner did not report the missing capability")
        previous = show(manual, manual_view, "manual.txt")
        assert previous["projects"] == [manual_view] and selected("aether-qa"), previous
        print(json.dumps({
            "case": "PRODUCT.SSH.FILES.LEGACY.FOLLOW.NATIVE.001",
            "result": "passed",
            "checks": ["upgrade message for old helper", "previous Files project retained", "terminal remains writable"],
        }), flush=True)
        return
    observed = show(origin, entry="origin.txt")
    assert observed["view"] != manual_view and manual_view in observed["projects"]
    assert "decoy.txt" not in observed["entries"]
    (origin / "after-refresh.txt").write_text("arrived after opening Files\n")
    driver.type("#files-entries", "\ue035")
    show(origin, observed["view"], "after-refresh.txt")

    driver.type("#files-follow-terminal", "\ue00d")
    wait(lambda: files()["following"], "Continuous directory follow did not turn on")
    change_directory(child)
    followed = show(child, observed["view"], "scoped.bin")
    assert not followed["selected"], followed
    driver.click('#files-entries option[value="scoped.bin"]')
    wait(lambda: driver.execute("return !document.querySelector('#files-copy').disabled"), "Scoped copy is disabled")
    driver.type("#files-copy", "\ue007")
    wait(lambda: files()["idle"] and "Copied 1 entry" in files()["status"], "Scoped file was not copied")

    change_directory(changed)
    another = show(changed, entry="changed.txt")
    assert another["view"] != observed["view"] and observed["view"] in another["projects"]
    assert not another["selected"], another
    driver.click(f'#files-projects option[value="{manual_view}"]')
    assert not show(manual, manual_view)["following"]
    driver.type("#files-paste", "\ue007")
    wait(lambda: (manual / "scoped.bin").is_file() and (manual / "scoped.bin").read_bytes() == payload,
         "A copied entry lost its original SSH scope")
    assert (child / "scoped.bin").read_bytes() == payload

    open_remote("aether-qa-two")
    change_directory(other)
    assert files()["view"] == manual_view
    go_to_terminal()
    target = show(other, entry="other.txt")
    assert target["view"] != manual_view and manual_view in target["projects"]
    assert "origin.txt" not in target["entries"]
    print(json.dumps({
        "case": "PRODUCT.SSH.FILES.FOLLOW.NATIVE.001",
        "result": "passed",
        "checks": ["kernel cwd over OSC 7", "exact within-root follow", "no implicit selection after follow",
                   "clipboard survives root change",
                   "cross-host copy from the original scope", "manual project remains independent",
                   "active SSH host selection", "focused F5 refresh"],
    }), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--runner-ssh-config", action="store_true")
    parser.add_argument("--legacy-helper", action="store_true", help="verify compatibility with a helper predating directory observation")
    args = parser.parse_args()
    shared["exercise"](args.aether.resolve(strict=True), args.helper.resolve(strict=True),
                       args.backend, args.compositor_libraries, use_runner_config=args.runner_ssh_config,
                       terminal_flow=lambda driver, owned: exercise_follow(driver, owned, legacy_helper=args.legacy_helper))
