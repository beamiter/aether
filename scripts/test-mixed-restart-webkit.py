#!/usr/bin/env python3
"""Real desktop restart of a local shell and two private authenticated SSH PTYs."""
import argparse
import json
import os
import runpy
import shlex
from pathlib import Path

shared = runpy.run_path(str(Path(__file__).with_name("test-remote-project-webkit.py")))
native = shared["native"]
wait = shared["wait"]


def check_restored_cwd(receipt, owned):
    # Shell redirection creates the file before pwd writes its line.
    # Wait for a complete record, then reject a wrong directory immediately.
    wait(lambda: receipt.is_file() and receipt.read_bytes().endswith(b"\n"),
         "restored local cwd receipt was not completed")
    actual = receipt.read_text().strip()
    assert actual == str(owned), (actual, str(owned))


def exercise_mixed_terminal_tabs(driver, owned, app):
    def stage():
        return driver.execute("""
            const result = (() => { __NATIVE_READ__ })();
            result.remote = document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent;
            return result;
        """.replace("__NATIVE_READ__",native["READ"]))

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

    def send_receipt(name, color=None):
        receipt = owned / (name + ".pid")
        command = f'printf "%s\\n" "$$" > {shlex.quote(str(receipt))}'
        if color:
            command = f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{color}m%20s\\033[0m\\r\\n' ''; " + command
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: receipt.is_file() and receipt.read_text().strip().isdigit(), f"missing shell receipt {name}")
        wait(lambda: stage()["writable"] and not stage()["draft"], "shell input did not settle")
        return native["shell_identity"](receipt)

    def panes():
        return driver.execute("""
            if (document.querySelector('#terminal-panes').dataset.nested !== 'true') return [];
            const layout = ['--pane-x', '--pane-y', '--pane-width', '--pane-height'];
            return Array.from(document.querySelectorAll('#active-pane, section[id^="preview-pane-"]'))
                .filter(pane => !pane.hidden).map(pane => ({
                    active: pane.id === 'active-pane',
                    geometry: layout.map(property => pane.style.getPropertyValue(property)),
                    pixel: Array.from(pane.querySelector('canvas').getContext('2d').getImageData(2, 2, 1, 1).data),
                }));
        """)

    def split(label, button):
        assert driver.execute("""
            const select = document.querySelector('#split-pane-source');
            const option = Array.from(select.options).find(item => item.textContent === arguments[0]);
            if (option) select.value = option.value;
            return !!option;
        """, [label])
        driver.type(button, "\ue007")

    driver.type("#open", "\ue007")
    wait(lambda: selected(None), "the local shell did not open")
    driver.type("#input", "cd " + shlex.quote(str(owned)))
    driver.type("#send", "\ue007")
    wait(lambda: stage()["writable"] and not stage()["draft"], "local cd did not settle")
    local = send_receipt("mixed-local-before")
    open_remote("aether-qa")
    first = send_receipt("mixed-ssh-first-before", "100;30;50")
    forbidden = owned / "mixed-draft-must-not-submit"
    draft = "touch " + shlex.quote(str(forbidden))
    driver.type("#input", draft)
    open_remote("aether-qa-two")
    second = send_receipt("mixed-ssh-second-before", "30;100;40")
    assert len({local, first, second}) == 3

    catalog = json.loads((owned / "data" / "local.jterm.frame-lab" / "ssh-terminals" / "sessions.json").read_text())
    remote_targets = [item["target"] for item in catalog["shells"]]
    assert len(remote_targets) == 2 and [item["epoch"] for item in remote_targets] == [1, 1]
    assert remote_targets[0]["session"] != remote_targets[1]["session"]

    split("Shell 1", "#split-tab-columns")
    wait(lambda: len(panes()) == 2, "The local and SSH panes did not split")
    split("aether-qa", "#split-tab-rows")
    wait(lambda: len(panes()) == 3, "The nested mixed split did not display")
    original = sorted(pane["geometry"] for pane in panes())

    checkpoint = wait(lambda: driver.execute("""
        const checkpoint = JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1') || 'null');
        return checkpoint?.layout?.tree ? checkpoint : null;
    """), "mixed split checkpoint missing")
    assert len(checkpoint["layout"]["views"]) == 3, checkpoint
    assert checkpoint["layout"]["local"]["tabs"][0]["cwd"] == str(owned), checkpoint
    saved = json.dumps(checkpoint, sort_keys=True)
    driver.close()
    wait(lambda: native["birth"](local[0]) != local[1], "local PTY survived application shutdown")
    assert native["birth"](first[0]) == first[1] and native["birth"](second[0]) == second[1]
    missing = os.environ.get("AETHER_TEST_MISSING_REMOTE") == "1"
    if missing:
        (owned / "terminal-two.sock").unlink()
    driver.open(app)
    wait(lambda: native["opened_page"](driver), "restarted application page")
    assert not stage()["tabs"] and not stage()["writable"]
    assert driver.execute("return document.querySelectorAll('#ssh-view-tab-list button').length") == 0
    assert json.dumps(driver.execute("return JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1'))"),sort_keys=True) == saved
    driver.type("#restore-local-layout", "\ue007")
    wait(lambda: "Restored saved workspace" in stage()["status"] or "incomplete" in stage()["status"], "workspace restore did not settle")
    if missing:
        assert "incomplete" in stage()["status"], stage()
        assert "previous checkpoint is retained" in stage()["status"], stage()
        assert json.dumps(driver.execute("return JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1'))"),sort_keys=True) == saved
        assert driver.execute("return Array.from(document.querySelectorAll('#ssh-view-tab-list button')).some(b=>b.textContent.includes('Disconnected'))")
        assert native["birth"](first[0]) == first[1]
        assert not forbidden.exists()
        print(json.dumps({"case":"PRODUCT.MIXED.RESTART.MISSING.NATIVE.001","result":"passed","checks":["unavailable remote placeholder","partial failure preserves exact checkpoint","surviving SSH PTY retained","no automatic retry"]}),flush=True)
        return
    assert "Restored saved workspace" in stage()["status"], stage()
    assert not stage()["writable"] and stage()["draft"] == ""
    restored = wait(lambda: panes() if len(panes()) == 3 else None, "Restored split did not show three panes")
    assert sorted(pane["geometry"] for pane in restored) == original, restored
    wait(lambda: any(pane["active"] and pane["pixel"] == [30, 100, 40, 255] for pane in panes()) and
         any(not pane["active"] and pane["pixel"] == [100, 30, 50, 255] for pane in panes()),
         "Restored SSH pane pixels or active placement changed")
    assert native["birth"](first[0]) == first[1] and native["birth"](second[0]) == second[1]
    remotes = driver.execute("return Array.from(document.querySelectorAll('#ssh-view-tab-list button'),b=>({id:b.dataset.sshView,text:b.textContent}))")
    assert len(remotes) == 2, remotes
    for remote in remotes:
        driver.type('#ssh-view-tab-list [data-ssh-view="'+remote["id"]+'"]', "\ue007")
        wait(lambda remote=remote: driver.execute("return document.querySelector('#ssh-view-tab-list [aria-current]')?.dataset.sshView") == remote["id"], "remote switch failed")
        assert not stage()["writable"] and stage()["draft"] == ""
    driver.type("#return-to-local-view", "\ue007")
    wait(lambda: selected(None), "fresh restored local did not activate")
    fresh = send_receipt("mixed-local-restarted")
    assert fresh != local
    receipt=owned/"mixed-restored-local.pwd"
    driver.type("#input", "pwd > " + shlex.quote(str(receipt)))
    driver.type("#send", "\ue007")
    check_restored_cwd(receipt, owned)
    assert not forbidden.exists()
    print(json.dumps({"case":"PRODUCT.MIXED.RESTART.NATIVE.001","result":"passed", "local_before":local,"local_after":fresh,"remote_first":first,"remote_second":second,"checks":["no network or PTY before explicit Restore","fresh local cwd","two distinct surviving SSH PTYs","mixed split geometry and active pane retained","exact restored SSH pixels","read-only remote reentry","draft never executed"]}),flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--missing-remote", action="store_true")
    parser.add_argument("--runner-ssh-config", action="store_true", help="reserve an empty SSH config slot on a disposable runner")
    args = parser.parse_args()
    app = args.aether.resolve(strict=True)
    if args.missing_remote:
        os.environ["AETHER_TEST_MISSING_REMOTE"] = "1"
    shared["exercise"](app, args.helper.resolve(strict=True), args.backend, args.compositor_libraries,
                       use_runner_config=args.runner_ssh_config,
                       terminal_flow=lambda driver, owned: exercise_mixed_terminal_tabs(driver, owned, app))
