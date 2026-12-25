#!/usr/bin/env python3
"""Probe an explicit GTK folder response in a disposable WebKitGTK view."""
import argparse
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
from urllib.parse import quote

chooser = runpy.run_path(str(Path(__file__).with_name("probe-native-folder-chooser.py")))
TITLE = "Aether isolated folder transport"
PLAIN = ("folder-probe", "src/probe.tsx")
LITERAL = ("folder-probe-中文-%20", "src/汉字%25.tsx")
DECOY = "folder-probe-中文- "
SOURCE = "// isolated preview transport\n"
HTML = """<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
body {margin:0}
input, button {position:absolute;left:16px;width:250px;height:25px}
#pick {top:16px} #read {top:112px}
</style>
<input id="pick" type="file" webkitdirectory multiple aria-label="Pick directory">
<button id="read">Confirm source read</button>
<script>
const pick = document.querySelector('#pick');
const paths = () => Array.from(pick.files, f => f.webkitRelativePath).sort();
function report(kind, value) {
    window.webkit.messageHandlers.audit.postMessage(JSON.stringify({kind, value}));
}
// Native dialog dismissal does not mean WebKit has processed the reply.
// Inspect the FileList on cancellation and independently before each real
// picker activation. Neither check reads bytes or needs a focus-sensitive
// extra click after dismissing the native dialog.
const snapshot = e => ({trusted: e.isTrusted && e.target === pick, files: paths()});
pick.addEventListener('cancel', e => report('snapshot', snapshot(e)));
pick.addEventListener('click', e => report('before-pick', snapshot(e)), true);
pick.onchange = () => report('change', paths());
document.querySelector('#read').onclick = async e => {
    if (!e.isTrusted) return;
    const file = Array.from(pick.files).find(f => f.webkitRelativePath === __AETHER_PROBE_SOURCE__);
    try {
        report('read', file && file.size <= 128 ? await file.text() : null);
    } catch {
        report('read', null);
    }
};
</script>"""


def child(owned, *, confirm_fixture, literal_names):
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2

    def record(kind, value):
        with (owned / "receipt.jsonl").open("a", encoding="utf-8") as out:
            print(json.dumps({"kind": kind, "value": value}), file=out)

    window = Gtk.Window(title=TITLE)
    window.set_default_size(440, 260)
    agent = WebKit2.UserContentManager()
    assert agent.register_script_message_handler("audit")

    def receive(_agent, result):
        value = json.loads(result.get_js_value().to_string())
        record(value["kind"], value["value"])

    agent.connect("script-message-received::audit", receive)
    view = WebKit2.WebView.new_with_user_content_manager(agent)
    window.add(view)
    folder, source = LITERAL if literal_names else PLAIN
    fixture = owned / folder
    encoded_fixture = quote(str(fixture), safe="/") if literal_names else str(fixture)
    pending = None
    cancelled_once = False

    def choose_directory(_view, request):
        nonlocal pending
        if pending is not None:
            request.cancel()
            record("dialog", "overlap-refused")
            return True
        fixed = confirm_fixture and cancelled_once
        if fixed:
            # This test-only dialog has no path entry, enumeration or mutation UI.
            # It isolates a trusted response from the stock folder chooser.
            dialog = Gtk.Dialog(title="Choose Folder", transient_for=window, modal=True)
            dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
            select = dialog.add_button("Confirm test folder", Gtk.ResponseType.ACCEPT)
        else:
            dialog = Gtk.FileChooserNative.new(
                "Choose Folder", window, Gtk.FileChooserAction.SELECT_FOLDER, "Select", "Cancel")
            dialog.set_local_only(True)
            dialog.set_modal(True)
        if not fixed and cancelled_once:
            # Isolate the GTK response + WebKit handoff from path-bar typing.
            # Preselect only the known fixture; actual GTK acceptance must
            # still come from the next native keyboard action.
            record("preselect", dialog.set_filename(str(fixture)))
        elif not fixed:
            dialog.set_current_folder(str(owned))

        def complete(sender, response):
            nonlocal pending, cancelled_once
            try:
                if response != Gtk.ResponseType.ACCEPT:
                    request.cancel()
                    cancelled_once = True
                    record("chooser", "cancelled")
                    return
                path = str(fixture) if fixed else sender.get_filename()
                if not path or Path(path) != fixture or not fixture.is_dir():
                    request.cancel()
                    record("chooser", "unexpected-selection")
                    return
                # WebKitGTK unescapes the API argument once. Encode literal
                # percent signs before passing the owned non-ASCII fixture.
                request.select_files([encoded_fixture])
                record("chooser", "accepted")
            finally:
                try:
                    sender.destroy()
                finally:
                    pending = None

        dialog.connect("response", complete)
        pending = dialog
        if fixed:
            dialog.show_all()
            select.grab_focus()
            record("confirm-focused", dialog.get_focus() == select)
        else:
            dialog.show()
        record("dialog", "shown" if dialog.get_visible() else "not-visible")
        return True

    def load_changed(_view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            record("ready", True)

    view.connect("run-file-chooser", choose_directory)
    view.connect("load-changed", load_changed)
    window.connect("destroy", Gtk.main_quit)
    window.show_all()
    view.load_html(HTML.replace("__AETHER_PROBE_SOURCE__", json.dumps(f"{folder}/{source}")), None)
    Gtk.main()


def exercise(owned, *, confirm_fixture, literal_names=False):
    def create(root, source, content=SOURCE):
        (root / "src").mkdir(parents=True)
        (root / source).write_text(content, encoding="utf-8")
        (root / "root.md").write_text("# isolated preview transport\n", encoding="utf-8")

    control = owned / PLAIN[0]
    create(control, PLAIN[1])
    folder, source = LITERAL if literal_names else PLAIN
    expected = sorted([f"{folder}/root.md", f"{folder}/{source}"])
    if literal_names:
        create(owned / folder, source)
        # Raw %20 would resolve to this different, still synthetic directory.
        create(owned / DECOY, source, "not the selected source\n")
    env = {key: os.environ[key] for key in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")}
    env.update({"PATH": "/usr/bin:/bin", "HOME": str(owned), "LC_ALL": "C.UTF-8",
                "GDK_BACKEND": "x11", "LIBGL_ALWAYS_SOFTWARE": "1"})
    for key in ("CONFIG", "DATA", "CACHE", "RUNTIME", "STATE"):
        path = owned / key.lower()
        path.mkdir(mode=0o700)
        env["XDG_RUNTIME_DIR" if key == "RUNTIME" else f"XDG_{key}_HOME"] = str(path)
    command = [sys.executable, "-B", __file__, "--child", str(owned)]
    if confirm_fixture:
        command.append("--confirm-fixture")
    if literal_names:
        command.append("--literal-names")
    process = subprocess.Popen(command, env=env, start_new_session=True)
    xdo = chooser["xdo"]
    wait = chooser["wait"]

    def receipts(kind):
        record = owned / "receipt.jsonl"
        if not record.is_file():
            return []
        # Ignore an in-flight append, not a malformed completed record.
        return [v["value"] for line in record.read_text(encoding="utf-8").splitlines(keepends=True)
                if line.endswith("\n") for v in [json.loads(line)] if v["kind"] == kind]

    def find_window():
        assert process.poll() is None, "Test view quit before the native check"
        match = xdo("search", "--onlyvisible", "--all", "--pid", str(process.pid), "--name", f"^{TITLE}$")
        ids = match.stdout.split() if match.returncode == 0 else []
        assert len(ids) <= 1, "Ambiguous fixture view; no input sent"
        return ids[0] if ids else None

    try:
        assert wait(lambda: receipts("ready") == [True], 10), "WebKit view not ready"
        window = wait(find_window, 5)
        assert window, "No native test window"

        def click(y):
            assert find_window() == window and chooser["unique_dialog"]() is None
            assert xdo("windowfocus", "--sync", window).returncode == 0
            assert chooser["focus_is"](window), "Test view does not own focus"
            assert xdo("mousemove", "--window", window, "45", str(y), "click", "1").returncode == 0

        click(29)
        cancelled = chooser["choose"](control, cancel_only=True)
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.ISOLATED_GTK_CANCEL", "outcome": cancelled,
                          "dialog": receipts("dialog")}), flush=True)
        assert cancelled == "control-dialog-cancelled", "Dedicated GTK Cancel did not close the chooser"
        assert receipts("dialog") == ["shown"], "Expected one visible GTK dialog before Cancel"
        assert wait(lambda: receipts("chooser") == ["cancelled"], 4), "Native cancellation not observed"
        snapshots = wait(lambda: receipts("snapshot"), 4)
        assert snapshots, "WebKit did not report an input cancellation"
        assert len(snapshots) == 1, "Duplicate WebKit input cancellation"
        assert snapshots[0]["trusted"] is True, "Cancellation did not come from the native picker"
        assert snapshots[0]["files"] == [], "Cancelled picker changed the file list"
        assert not receipts("change") and not receipts("read")
        click(29)
        readiness = "confirm-focused" if confirm_fixture else "preselect"
        assert wait(lambda: receipts(readiness) == [True], 4), f"GTK did not record {readiness}"
        before_pick = [{"trusted": True, "files": []}] * 2
        assert wait(lambda: len(receipts("before-pick")) >= 2, 4), "Missing pre-selection FileList snapshot"
        assert receipts("before-pick") == before_pick, "Expected an empty FileList before both trusted picker clicks"
        assert not receipts("change") and not receipts("read"), "Unexpected activity before confirming the folder"
        modal = wait(chooser["unique_dialog"], 7)
        assert modal, "No visible folder dialog after preparing the fixture"
        if confirm_fixture:
            owned_modal = xdo("search", "--onlyvisible", "--all", "--pid", str(process.pid),
                              "--name", "^Choose Folder$")
            assert owned_modal.returncode == 0 and owned_modal.stdout.split() == [modal]
        assert xdo("windowfocus", "--sync", modal).returncode == 0
        chooser["send"](modal, "key", "--clearmodifiers", "space" if confirm_fixture else "Return")
        closed = bool(wait(lambda: chooser["unique_dialog"]() != modal, 4))
        responded = bool(wait(lambda: receipts("chooser") == ["cancelled", "accepted"], 4))
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.ISOLATED_GTK_SELECT_FOLDER",
                          "dialog_closed": closed, "confirm_fixture": confirm_fixture,
                          "chooser_responses": receipts("chooser")}), flush=True)
        assert closed, "Dedicated GTK action did not close the folder chooser"
        assert responded, "GTK did not return the exact fixture as an accepted directory"
        assert receipts("dialog") == ["shown", "shown"], "Expected one visible GTK dialog per request"
        assert wait(lambda: receipts("change") == [expected], 8), "Wrong WebKit relative file list"
        assert not receipts("read"), "File bytes read without explicit confirmation"
        click(125)
        assert wait(lambda: receipts("read") == [SOURCE], 4), "Confirmed file bytes differ"
        assert receipts("snapshot") == snapshots, "Unexpected additional WebKit input cancellation"
        assert receipts("before-pick") == before_pick, "Unexpected additional picker activation"
        assert receipts("change") == [expected], "File list changed after accepting the fixture"
        print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.ISOLATED_WEBKIT_FOLDER_TRANSPORT",
                          "confirm_fixture": confirm_fixture, "literal_names": literal_names,
                          "trusted_input_cancel": True, "cancel_kept_empty": True, "empty_before_reopen": True,
                          "exact_relative_paths": True,
                          "exact_confirmed_bytes": True}), flush=True)
    finally:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--child", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--confirm-fixture", action="store_true",
                        help="use a disposable GTK confirmation of the exact fixture, not a picker")
    parser.add_argument("--literal-names", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.literal_names and (args.child is None or not args.confirm_fixture):
        parser.error("literal-name case is internal to the fixture confirmation")
    if not all(os.environ.get(k) for k in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")):
        parser.error("use disposable authenticated Xvfb and dbus-run-session")
    if args.child is not None:
        if (not args.child.is_absolute() or args.child.resolve() != args.child
                or not args.child.name.startswith("aether-folder-probe-")
                or os.environ.get("HOME") != str(args.child)):
            parser.error("child requires the isolated fixture home")
        child(args.child, confirm_fixture=args.confirm_fixture, literal_names=args.literal_names)
    else:
        for literal_names in ((False, True) if args.confirm_fixture else (False,)):
            with tempfile.TemporaryDirectory(prefix="aether-folder-probe-") as directory:
                exercise(Path(directory), confirm_fixture=args.confirm_fixture, literal_names=literal_names)


if __name__ == "__main__":
    main()
