#!/usr/bin/env python3
"""Native Docker Files in a disposable non-root container without Aether installed."""

import argparse
import shutil
import uuid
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
            "web/local-layout.js",
            "scripts/test-two-local-webkit.py",
            "scripts/test-docker-files-webkit.py",
        ]
    }
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=False)
    last_state = None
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

        helper = args.helper.resolve(strict=True)
        require(digest(helper) == args.helper_sha256, "unexpected static helper")
        frozen_helper = owned / "aether-terminal-host"
        shutil.copy2(helper, frozen_helper)
        require(
            digest(frozen_helper) == args.helper_sha256,
            "static helper changed during copy",
        )
        env["AETHER_DOCKER_FILES_HELPER"] = str(frozen_helper)
        for key in [
            "DOCKER_HOST",
            "DOCKER_CONTEXT",
            "DOCKER_TLS_VERIFY",
            "DOCKER_CERT_PATH",
            "DOCKER_CONFIG",
        ]:
            if key in os.environ:
                env[key] = os.environ[key]
        if "DOCKER_CONFIG" not in env and (Path.home() / ".docker").is_dir():
            env["DOCKER_CONFIG"] = str(Path.home() / ".docker")
        downloads = owned / "downloads"
        downloads.mkdir()
        (Path(env["XDG_CONFIG_HOME"]) / "user-dirs.dirs").write_text(
            f'XDG_DOWNLOAD_DIR="{downloads}"\n'
        )
        name = "aether-files-ui-" + uuid.uuid4().hex[:16]
        library = Path(env["XDG_CONFIG_HOME"]) / "aether/remote-hosts.toml"
        library.parent.mkdir(mode=0o700, exist_ok=True)
        library.write_text(f'[[remote_hosts]]\nname = "QA container"\nhost = "{name}"\ndocker = true\nremote_shell = "/bin/sh"\n')
        library.chmod(0o600)
        created = subprocess.run(
            [
                "docker",
                "run",
                "--pull=never",
                "--detach",
                "--rm",
                "--network=none",
                "--read-only",
                "--tmpfs",
                "/tmp:rw,exec,nosuid,nodev,mode=1777",
                "--user",
                "1000:1000",
                "--name",
                name,
                args.image,
                "/bin/sh",
                "-c",
                "exec sleep 600",
            ],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
            text=True,
        )
        container = created.stdout.strip()
        require(len(container) == 64, "Docker did not return a container identity")
        cleanup.callback(
            subprocess.run,
            ["docker", "rm", "--force", "--", container],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        def docker(script):
            return subprocess.check_output(
                ["docker", "exec", "--", container, "/bin/sh", "-c", script], env=env
            )

        remote_text = "Docker project 中文\n<script>literal</script>\n"
        docker(
            "mkdir /tmp/project; printf '%s' "
            + shlex.quote(remote_text)
            + " >/tmp/project/same.md; mkdir -p /tmp/project/nested/sub; cp /tmp/project/same.md /tmp/project/nested/sub/leaf.md; ln -s /etc/passwd /tmp/project/hidden-link"
        )

        absent = subprocess.run(
            [
                "docker",
                "exec",
                "--",
                container,
                "/bin/sh",
                "-c",
                "command -v aether-terminal-host",
            ],
            env=env,
            stdout=subprocess.PIPE,
        )
        require(
            absent.returncode != 0,
            "fixture already contains an installed Aether helper",
        )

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
            nonlocal last_state
            last_state = driver.execute(F["READ"])
            return last_state

        def wait(predicate, label):
            return F["wait_for"](predicate, label, timeout=20)

        def snapshot():
            driver.click("#copy-visible")
            return state()["dump"]

        def text(selector):
            return driver.execute(
                "return document.querySelector("
                + json.dumps(selector)
                + ").textContent;"
            )

        def choose(entry):
            selector = (
                "#files-entries option[value="
                + json.dumps(entry, ensure_ascii=False)
                + "]"
            )
            wait(
                lambda: driver.execute(
                    "return !!document.querySelector(" + json.dumps(selector) + ");"
                ),
                "missing Docker entry " + entry,
            )
            wait(
                lambda: (
                    not driver.execute(
                        "return document.querySelector('#files-entries').disabled;"
                    )
                ),
                "Docker entries are busy",
            )
            selected = driver.execute(
                "return Array.from(document.querySelector('#files-entries').selectedOptions,o=>o.value);"
            )
            for value in selected:
                if value != entry:
                    driver.click(
                        "#files-entries option[value="
                        + json.dumps(value, ensure_ascii=False)
                        + "]"
                    )
            if entry not in selected:
                driver.click(selector)

        try:
            wait(lambda: F["opened_page"](driver), "native page not loaded")
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
            driver.click("#ssh-files > summary")
            driver.click('#files-location option[value="docker"]')
            wait(
                lambda: "Docker" in text("#files-host-label"),
                "Docker location label missing",
            )
            driver.click("#files-hosts-open")
            saved = '#remote-host-list li[data-index="0"] [data-action="files"]'
            wait(lambda: driver.execute("return document.querySelector(arguments[0])?.disabled === false", [saved]),
                 "Docker host unavailable in Files")
            driver.click(saved)
            wait(lambda: driver.execute("""
                return document.activeElement.id === 'files-root' && !document.activeElement.value &&
                    document.querySelector('#files-location').value === 'docker' &&
                    document.querySelector('#files-host').value === arguments[0] &&
                    document.querySelector('#files-browser').hidden
            """, [name]), "Files did not stage the exact saved Docker host")
            driver.type("#files-root", "/tmp/project")
            driver.click("#files-open")
            choose("same.md")
            require(
                "docker" in text("#files-source").lower(),
                "Docker source identity not displayed",
            )
            require(
                not driver.execute(
                    "return !!document.querySelector('#files-entries option[value=\"hidden-link\"]');"
                ),
                "Docker symlink escaped listing policy",
            )
            docker(
                'for path in /tmp/aether-files.*; do [ ! -e "$path" ] || exit 4; done'
            )
            driver.click("#files-preview")
            expected = remote_text
            wait(
                lambda: text("#files-text") == expected, "Docker preview bytes changed"
            )
            require(
                not driver.execute(
                    "return !!document.querySelector('#files-text script');"
                ),
                "Docker file text was parsed as markup",
            )
            driver.click("#files-rename")
            wait(
                lambda: driver.execute(
                    "return document.querySelector('#files-rename-dialog').open;"
                ),
                "Docker rename review missing",
            )
            driver.clear("#files-rename-name")
            driver.type("#files-rename-name", "renamed 中文.md")
            driver.click("#files-rename-confirm")
            choose("renamed 中文.md")
            require(
                docker("cat '/tmp/project/renamed 中文.md'").decode() == expected,
                "Docker rename changed bytes",
            )
            driver.click("#files-preview")
            wait(
                lambda: text("#files-text") == expected,
                "renamed Docker preview missing",
            )
            driver.click("#files-download")
            downloaded = downloads / "renamed 中文.md"
            wait(downloaded.is_file, "Docker text download not saved")
            require(
                downloaded.read_text() == expected, "Docker text download bytes changed"
            )
            choose("nested")
            driver.click("#files-enter")
            wait(
                lambda: text("#files-source").endswith("/nested"),
                "Docker nested browsing failed",
            )
            driver.click("#files-parent")
            choose("nested")
            wait(
                lambda: (
                    not driver.execute(
                        "return document.querySelector('#files-download-folder').disabled;"
                    )
                ),
                "Docker helper did not negotiate v4 directory downloads",
            )
            driver.click("#files-download-folder")
            directory_leaf = downloads / "nested" / "sub" / "leaf.md"
            wait(directory_leaf.is_file, "Docker directory download not published")
            require(
                directory_leaf.read_text() == remote_text,
                "Docker directory download changed nested bytes",
            )
            choose("renamed 中文.md")
            payload = bytes(index % 251 for index in range(3 * 1024 * 1024 + 123))
            upload = owned / "binary upload.bin"
            upload.write_bytes(payload)
            driver.type("#files-local", str(upload))
            driver.click("#files-upload")
            choose(upload.name)
            require(
                docker("stat -c %u '/tmp/project/binary upload.bin'").strip()
                == b"1000",
                "Docker upload bypassed configured user",
            )
            require(
                docker("sha256sum '/tmp/project/binary upload.bin'").decode().split()[0]
                == hashlib.sha256(payload).hexdigest(),
                "Docker upload bytes changed",
            )
            driver.click("#files-download")
            binary_download = downloads / upload.name
            wait(binary_download.is_file, "Docker binary download not saved")
            require(
                binary_download.read_bytes() == payload,
                "Docker binary download bytes changed",
            )
            wait(
                lambda: driver.execute("return !document.querySelector('#files-close').disabled;"),
                "Docker transfer receipt did not release the Close button",
            )
            driver.click("#files-close")
            wait(
                lambda: text("#files-source") == "" and text("#files-text") == "",
                "Docker close retained stale evidence",
            )

            def helper_gone():
                top = subprocess.check_output(
                    ["docker", "top", container, "-eo", "pid,args"], env=env, text=True
                )
                return "files-ephemeral" not in top

            wait(helper_gone, "closed Docker Files helper is still running")
            docker(
                'for path in /tmp/aether-files.*; do [ ! -e "$path" ] || exit 4; done'
            )
            # Reuse the same reviewed target in a regular interactive
            # Docker tab. A separate exec verifies where the keystrokes land.
            driver.click("#settings-open")
            driver.click("#settings-hosts")
            connect = '#remote-host-list li[data-index="0"] [data-action="connect"]'
            wait(lambda: driver.execute("return document.querySelector(arguments[0])?.disabled === false", [connect]),
                 "missing Docker connection")
            driver.click(connect)
            wait(lambda: driver.execute("return document.activeElement.id === 'remote-host-back'"),
                 "connection did not default to Cancel")
            require(name in text("#remote-host-details"), "Docker review changed the container")
            driver.click("#remote-host-launch-confirm")
            wait(lambda: driver.execute("""
                return document.activeElement.id === 'ime-input' &&
                    document.querySelector('#session-state').textContent === 'Docker · Live'
            """), "Docker terminal was not ready")
            marker = uuid.uuid4().hex
            proof = "/tmp/project/" + marker
            driver.type("#ime-input", f"echo {marker} > {proof}" + "\ue007")
            wait(lambda: docker(f"if test -f {proof}; then cat {proof}; fi").strip() == marker.encode(),
                 "input did not reach the selected Docker shell")
            require(docker(f"stat -c %u {proof}").strip() == b"1000", "shell did not use configured user")
            driver.type("#ime-input", "exit" + "\ue007")
            wait(lambda: text("#session-state") == "Docker · Exited", "container shell did not exit")
            driver.close_terminal()
            result = {
                "case_id": "PRODUCT.DOCKER_FILES.NATIVE.001",
                "result": "passed",
                "backend": args.backend,
                "binary_sha256": args.sha256,
                "helper_sha256": args.helper_sha256,
                "container_id": container,
                "configured_uid": 1000,
                "saved_docker_host_selected": True,
                "docker_shell_input_and_exit": True,
                "preinstalled_helper_required": False,
                "browse_preview_rename": True,
                "v4_directory_download_exact_bytes": True,
                "text_and_binary_upload_download": True,
                "streamed_bytes": len(payload),
                "source_retired_on_close": True,
                "helper_reaped_and_ephemeral_files_removed": True,
            }
        except BaseException:
            with contextlib.suppress(Exception):
                (output / "failure-files.json").write_text(
                    json.dumps(
                        {
                            "status": text("#files-status"),
                            "source": text("#files-source"),
                            "snapshot": text("#files-text"),
                        },
                        indent=2,
                    )
                    + "\n"
                )
            (output / "failure-state.json").write_text(
                json.dumps(last_state, indent=2) + "\n"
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
    parser.add_argument("--helper", type=Path, required=True)
    parser.add_argument("--helper-sha256", required=True)
    parser.add_argument("--image", default="ubuntu:24.04")
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
