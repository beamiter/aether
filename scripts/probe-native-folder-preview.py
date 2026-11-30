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


def probe(driver, project, chooser_command):
    # WebDriver Element Click rejects a file-upload input and Set Value
    # bypasses GTK. Click its associated label, which a user can activate.
    label = "label:has(> #preview-folder)"
    driver.element_path(label)  # open the containing tools before arming the chooser helper
    # Preserve the helper's fixed dialog-outcome receipt in CI, including failures.
    child = subprocess.Popen(chooser_command + [str(project)], stdin=subprocess.DEVNULL)
    try:
        driver.click(label)
        if child.wait(timeout=18):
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
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)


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
                    "GDK_BACKEND": "x11", "LIBGL_ALWAYS_SOFTWARE": "1", "TAURI_WEBVIEW_AUTOMATION": "true"})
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
                probe(driver, project, ["/usr/bin/python3", str(helper)])
            finally:
                try:
                    driver.close()
                finally:
                    native["stop_driver"](process)


if __name__ == "__main__":
    main()
