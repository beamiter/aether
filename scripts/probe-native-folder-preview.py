#!/usr/bin/env python3
"""Check Aether's real Linux WebKit folder chooser on a private Xvfb display."""
import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import tempfile

native = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
wait = native["wait_for"]


def folder_state(driver):
    return driver.execute("""
        const picker = document.querySelector('#preview-folder');
        return {
            paths: Array.from(picker.files, file => file.webkitRelativePath).slice(0, 3),
            count: picker.files.length,
            options: Array.from(document.querySelector('#preview-files').options, option => option.value),
            previewClosed: document.querySelector('#file-preview').hidden,
        };
    """)


def picker_pointer(driver, selector):
    # Element Click rejects a file-upload input. A pointer action can
    # instead hit the actual browser control, without setting its value.
    driver.element_path(selector)
    point = driver.execute("""
        const input = document.querySelector(arguments[0]);
        input.scrollIntoView({block: 'center', inline: 'nearest'});
        const rect = input.getBoundingClientRect();
        const x = Math.floor(rect.left + Math.min(24, rect.width / 2));
        const y = Math.floor(rect.top + rect.height / 2);
        const hit = document.elementFromPoint(x, y);
        if (hit !== input || input.disabled) return null;
        window.aetherFolderProbeClicks = {trusted: 0, untrusted: 0};
        input.addEventListener('click', event => {
            window.aetherFolderProbeClicks[event.isTrusted ? 'trusted' : 'untrusted']++;
        }, {capture: true});
        return [x, y];
    """, [selector])
    if not point:
        raise AssertionError("No unobscured file input target in the native viewport")
    return point


def activate_picker(driver, project, chooser_command, *, control=False):
    x, y = picker_pointer(driver, "#preview-single" if control else "#preview-folder")
    child = subprocess.Popen(chooser_command + [str(project)], stdin=subprocess.DEVNULL)
    try:
        driver.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "folder-preview", "parameters": {"pointerType": "mouse"},
            "actions": [{"type": "pointerMove", "origin": "viewport", "x": x, "y": y},
                        {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}],
        }]})
        outcome = child.wait(timeout=18)
        clicks = driver.execute("return window.aetherFolderProbeClicks;")
        variant = "SINGLE_FILE_CONTROL_ACTIVATION" if control else "NATIVE_FOLDER_ACTIVATION"
        print(json.dumps({"case": f"AETHER.LOCAL_PREVIEW.{variant}",
                          "trusted_clicks": clicks["trusted"], "untrusted_clicks": clicks["untrusted"]}),
              flush=True)
        assert clicks == {"trusted": 1, "untrusted": 0}, "the file control did not receive one trusted click"
        return outcome
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)


def positive_control(driver, project, chooser_command):
    outcome = activate_picker(driver, project, chooser_command + ["--cancel-only"], control=True)
    assert outcome == 0, "GTK single-file picker control did not open and cancel"
    untouched = driver.execute("""
        return document.querySelector('#preview-single').files.length === 0 &&
            document.querySelector('#preview-files').options.length === 0 &&
            document.querySelector('#file-preview').hidden;
    """)
    assert untouched, "cancelled single-file picker changed preview authority"


def probe(driver, project, chooser_command):
    if activate_picker(driver, project, chooser_command):
        raise AssertionError("GTK folder chooser did not accept the controlled fixture")
    def selected():
        state = folder_state(driver)
        return state if state["count"] else None

    receipt = wait(selected, "GTK choice did not return a FileList")
    assert receipt["count"] == 2, receipt
    assert sorted(receipt["paths"]) == ["folder-probe/root.md", "folder-probe/src/probe.tsx"], receipt
    assert receipt["options"] == ["root.md", "src/probe.tsx"] and receipt["previewClosed"], receipt
    print(json.dumps({"case": "AETHER.LOCAL_PREVIEW.NATIVE_FOLDER_CHOOSER",
                      "backend": "x11", "exact_relative_paths": True,
                      "offered_files": 2, "preview_remained_closed": True}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aether", type=Path)
    parser.add_argument("--chooser-helper", type=Path,
                        default=Path(__file__).with_name("probe-native-folder-chooser.py"))
    args = parser.parse_args()
    binary, helper = (p.resolve(strict=True) for p in (args.aether, args.chooser_helper))
    webdriver = shutil.which("WebKitWebDriver")
    if not webdriver or not os.environ.get("DISPLAY") or not os.environ.get("XAUTHORITY"):
        parser.error("run inside an authenticated, disposable Xvfb display with WebKitWebDriver")
    with tempfile.TemporaryDirectory(prefix="aether-folder-probe-") as directory:
        owned = Path(directory)
        project = owned / "folder-probe"
        (project / "src").mkdir(parents=True)
        (project / "root.md").write_text("Only a fixture.\n")
        (project / "src" / "probe.tsx").write_text("// Only a nested fixture.\n")
        env = {key: os.environ[key] for key in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")
               if key in os.environ}
        env.update({"HOME": directory, "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8",
                    "GDK_BACKEND": "x11", "LIBGL_ALWAYS_SOFTWARE": "1", "AETHER_AGENT_WORKSPACE": "0", "AETHER_STARTUP": "welcome", "TAURI_WEBVIEW_AUTOMATION": "true"})
        for name in ("CACHE", "CONFIG", "DATA", "RUNTIME", "STATE"):
            path = owned / name.lower()
            path.mkdir(mode=0o700)
            env["XDG_RUNTIME_DIR" if name == "RUNTIME" else f"XDG_{name}_HOME"] = str(path)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        driver = native["Driver"](port)
        with (owned / "driver.log").open("wb") as log:
            process = subprocess.Popen([webdriver, "--host=127.0.0.1", f"--port={port}"],
                                       cwd=owned, env=env, stdout=log, stderr=subprocess.STDOUT,
                                       start_new_session=True)

            def ready():
                if process.poll() is not None:
                    raise RuntimeError("WebKitWebDriver exited before readiness")
                try:
                    return driver.request("GET", "/status", timeout=1).get("ready")
                except OSError:
                    return False

            try:
                wait(ready, "private WebKitWebDriver")
                driver.open(binary)
                command = ["/usr/bin/python3", str(helper)]
                positive_control(driver, project, command)
                probe(driver, project, command)
            finally:
                try:
                    driver.close()
                finally:
                    native["stop_driver"](process)


if __name__ == "__main__":
    main()
