#!/usr/bin/env python3
"""Exercise real Forge -> Aether running native task control on private Xvfb.

Only native GTK/WebKit inputs mutate application state. The existing Workspace
Observer is read-only. Run validate-running-task-handover.py independently.
"""

import argparse
import contextlib
import signal
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
import time
import traceback
from types import SimpleNamespace

from eva_fixture import prepare_aether_host

SCHEMA = "jterm-running-task-handover/v1"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text())


def verify_inputs(args):
    candidate = read_json(args.candidate)
    artifacts = read_json(args.artifacts)
    identities, binaries, captured = ({}, {}, {})
    for name in ("forge", "aether", "jterm_core", "jcompanion"):
        source = args.source_root / name
        revision = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=source, text=True
        ).strip()
        require(
            revision == candidate["repositories"][name]["commit"],
            f"{name}: candidate revision differs",
        )
        require(
            not subprocess.check_output(
                ["git", "status", "--porcelain"], cwd=source
            ).strip(),
            f"{name}: frozen source is dirty",
        )
        for relative, entry in candidate["repositories"][name]["locks"].items():
            require(
                digest(source / relative) == entry["sha256"], f"{name}: lock differs"
            )
        identities[name] = {"commit": revision, "source": str(source)}
    for name, area, repo, target in (
        ("forge", "builds", "forge", "forge"),
        ("aether", "builds", "aether", "tauri-terminal-lab"),
        ("jterm-sessiond", "services", "jterm_core", "jterm-sessiond"),
        ("jcompaniond", "services", "jcompanion", "jcompaniond"),
    ):
        entry = artifacts[area][name]
        binary, cargo = (
            Path(entry["path"]).resolve(strict=True),
            Path(entry["build_json"]).resolve(strict=True),
        )
        require(digest(binary) == entry["sha256"], f"{name}: executable hash differs")
        require(
            digest(cargo) == entry.get("build_json_sha256", entry.get("build_sha256")),
            f"{name}: Cargo log hash differs",
        )
        messages = [
            json.loads(line) for line in cargo.read_text().splitlines() if line.strip()
        ]
        rows = [
            row
            for row in messages
            if row.get("reason") == "compiler-artifact"
            and row.get("target", {}).get("name") == target
            and row.get("executable")
            and (row.get("profile", {}).get("test") is False)
        ]
        require(
            len(rows) == 1 and rows[0]["executable"] == entry["build_path"],
            f"{name}: Cargo does not identify the recorded executable",
        )
        require(
            [
                row.get("success")
                for row in messages
                if row.get("reason") == "build-finished"
            ]
            == [True],
            f"{name}: Cargo did not finish successfully",
        )
        if area == "builds":
            receipt_path = Path(entry["receipt"]).resolve(strict=True)
            receipt = read_json(receipt_path)
            require(
                receipt.get("status") == "passed"
                and receipt.get("source_revision") == identities[repo]["commit"],
                f"{name}: build receipt does not bind this source revision",
            )
            require(
                receipt.get("core_revision") == identities["jterm_core"]["commit"],
                f"{name}: build receipt uses another core revision",
            )
            require(
                "eva-handoff-recovery" in rows[0].get("features", []),
                f"{name}: wrong build feature",
            )
            captured[f"{name}-build-receipt.json"] = receipt_path
        else:
            require(
                entry["commit"] == identities[repo]["commit"],
                f"{name}: wrong service revision",
            )
        captured[f"{name}-cargo.jsonl"] = cargo
        binaries[name] = {
            "path": str(binary),
            "sha256": entry["sha256"],
            "source_commit": identities[repo]["commit"],
        }
    auxiliary = {}
    for name in ("shell", "wm"):
        executable = getattr(args, name)
        expected = getattr(args, name + "_sha256").lower()
        require(
            digest(executable) == expected, f"{name}: fixture executable hash differs"
        )
        auxiliary[name] = {"path": str(executable), "sha256": expected}
    captured.update(
        {
            "candidate.json": args.candidate,
            "artifacts.json": args.artifacts,
            "driver.py": Path(__file__).resolve(),
        }
    )
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    archive = args.output / "inputs"
    archive.mkdir(mode=0o700)
    for name, path in captured.items():
        shutil.copyfile(path, archive / name)
    return {
        "candidate_sha256": digest(args.candidate),
        "artifacts_sha256": digest(args.artifacts),
        "sources": identities,
        "executables": binaries,
        "auxiliary": auxiliary,
        "archived_inputs": {name: digest(archive / name) for name in captured},
    }


def exercise(args, provenance):
    out = args.output
    src = args.source_root
    creation = src / "jterm_core/tests/terminal-family/eva-draft/creation"
    sys.path[:0] = [str(src / "jcompanion/tests"), str(creation)]
    from native_windows import NativeSession, edit_setting
    from native_eva_work_card import configure_provider
    import gtk_ui
    import aether_ui

    support = runpy.run_path(str(creation.parent / "native.py"))
    runner = runpy.run_path(str(creation / "run.py"))
    fixtures = runpy.run_path(str(src / "aether/scripts/test-two-local-webkit.py"))
    wait = support["wait_for"]
    gates = {
        "builds": {
            name: provenance["executables"][name] for name in ["forge", "aether"]
        },
        "services": {
            name: provenance["executables"][name]
            for name in ["jterm-sessiond", "jcompaniond"]
        },
    }
    session = support["private_session_type"](NativeSession, edit_setting)(
        SimpleNamespace(
            host=[
                ("forge", Path(gates["builds"]["forge"]["path"])),
                ("aether", Path(gates["builds"]["aether"]["path"])),
            ],
            daemon=Path(gates["services"]["jcompaniond"]["path"]),
            wm=args.wm,
            shell=args.shell,
            renderer="cairo",
            compositor="glx",
            screen="3200x1200",
            frame_sync=True,
            task_canvas=False,
            performance_run=True,
            aether_fixtures=src / "aether/scripts/test-two-local-webkit.py",
        )
    )
    report = {
        "schema": SCHEMA,
        "provenance": provenance,
        "passed": False,
        "scope": "Actual separate Forge GTK and Aether WebKit GUI native task handover; private Xvfb and fixture app-server only",
        "private_root": str(session.root),
        "binaries": session.binary_hashes,
        "events": [],
    }

    def event(name, **details):
        row = {"event": name, "monotonic_ns": time.monotonic_ns(), **details}
        report["events"].append(row)
        print(name, flush=True)
        (out / "progress.json").write_text(json.dumps(report, indent=2) + "\n")

    def picture(name):
        session.command(
            "import", "-window", "root", str(out / (name + ".png")), timeout=15
        )

    def readfile(name):
        p = session.root / name
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    try:
        aether_ui.configure_session(session, "aether")
        gtk_ui.configure_session(session, "forge")
        requests = configure_provider(session)
        session.env["CODEX_HOME"] = str(session.root / "native-profile")
        session.env["CLAUDE_CONFIG_DIR"] = str(session.root / "unused-claude-profile")
        repo, baseline = fixtures["prepare_native_task"](
            session.root, session.env, session.root / "bin"
        )
        workspace = session.root / "bin/jterm-sessiond"
        shutil.copy2(gates["services"]["jterm-sessiond"]["path"], workspace)
        workspace.chmod(0o700)
        session.binary_hashes["jterm-sessiond"] = digest(workspace)
        require(
            session.binary_hashes["jterm-sessiond"]
            == provenance["executables"]["jterm-sessiond"]["sha256"],
            "private Workspace copy differs",
        )
        session.start_display()
        gtk_ui.start_accessibility(session)
        real_runtime = args.systemd_runtime
        require(
            (real_runtime / "bus").is_socket(),
            "handover invariant failed: (real_runtime / 'bus').is_socket()",
        )
        hostlog = (out / "workspace.log").open("wb")
        session.logs.append(hostlog)
        host = subprocess.Popen(
            [
                "/usr/bin/strace",
                "-D",
                "-f",
                "-yy",
                "-s",
                "65536",
                "-e",
                "trace=read,write,recvfrom,sendto,getsockopt",
                "-o",
                str(out / "workspace-wire.strace"),
                str(workspace),
                "--jterm-session-host",
            ],
            env={
                **session.env,
                "XDG_RUNTIME_DIR": str(real_runtime),
                "DBUS_SESSION_BUS_ADDRESS": f"unix:path={real_runtime}/bus",
            },
            stdout=hostlog,
            stderr=hostlog,
            start_new_session=True,
        )
        session.processes.append(host)
        endpoint = Path(session.env["JTERM_WORKSPACE_STATE_DIR"]) / "run/host.sock"
        wait("owned Workspace socket", endpoint.is_socket)
        observer = runner["Observer"](endpoint, host.pid, out)

        def command(name, values):
            return {"Ok": observer.call({name: values})[0]}

        def catalog():
            return command("NativeCatalog", {"after": None, "limit": 16})["Ok"][
                "NativeCatalog"
            ]["entries"]

        require(catalog() == [], "handover invariant failed: catalog() == []")
        session.daemon = session.launch(
            "daemon", [str(session.binaries["jcompaniond"]), str(requests.parent)]
        )
        wait("coordinator", (session.root / "eva.sock").is_socket)
        prepare_aether_host(session)
        session.launch_host(0, instance="forge")
        ui = gtk_ui.GtkCreationUI(session, "forge", instance="forge")
        event(
            "forge_open",
            pid=ui.pid,
            window=ui.window,
            identity=support["process_identity"](session, "forge", "forge"),
        )
        ui._keys("ctrl+alt+shift+t")
        time.sleep(0.5)
        ui._click(
            ui._visible("New task", role="push button"),
            label="new_project_task_clicked",
        )

        def fill(name, value):
            node = ui._visible(name, kind="editable")
            ui._click(node, label=name.replace(" ", "_"))
            ui._keys("ctrl+a")
            ui._type(value)
            require(
                ui._visible(name, kind="editable")["text"] == value,
                "handover invariant failed: ui._visible(name, kind='editable')['text'] == value",
            )

        fill("Task title", "Forge running migration witness")
        fill("Repository directory", str(repo))
        fill(
            "Task goal",
            "Review the fixture approval. Preserve this task while switching terminal views.",
        )
        picture("01-forge-authored")
        ui._click(
            ui._visible("Create task", kind="button"),
            label="ordinary_task_create_clicked",
        )
        time.sleep(2)
        ui._click(
            ui._visible("Start Codex", role="push button"),
            label="forge_start_codex_clicked",
        )
        entries = wait("one actual native task", lambda: catalog() or None)
        require(len(entries) == 1, "handover invariant failed: len(entries) == 1")
        task = entries[0]["id"]

        def snapshot():
            return command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]

        before = wait(
            "actual fixture pending approval",
            lambda: (
                s
                if ((s := snapshot()).get("view") or {}).get("pending_approvals")
                else None
            ),
        )
        require(
            before["task"]["provider"] == "codex",
            "handover invariant failed: before['task']['provider'] == 'codex'",
        )
        require(
            len(readfile("native-provider-starts")) == 1,
            "handover invariant failed: len(readfile('native-provider-starts')) == 1",
        )
        provider = readfile("native-provider-starts")[0]
        event("forge_started", task=task, snapshot=before, provider=provider)
        picture("02-forge-running")
        session.launch_host(1, instance="aether")
        d = session.aether_driver
        require(
            session.window_pids["aether"] != ui.pid,
            "handover invariant failed: session.window_pids['aether'] != ui.pid",
        )
        event(
            "aether_open",
            pid=session.window_pids["aether"],
            window=session.windows["aether"],
            identity=support["process_identity"](session, "aether", "aether"),
        )

        def click(selector):
            d.execute(
                "document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'})",
                [selector],
            )
            d.click(selector)

        def enabled(selector):
            return d.execute(
                "return !document.querySelector(arguments[0]).disabled", [selector]
            )

        for selector in ["#agent-workspace", "#workspace-native"]:
            if not d.execute(
                "return document.querySelector(arguments[0]).open", [selector]
            ):
                click(selector + " > summary")
        click("#native-refresh")
        wait(
            "Aether discovered exact task",
            lambda: (
                d.execute('return document.querySelector("#native-select").value')
                == task
            ),
        )
        wait("Aether Open task enabled", lambda: enabled("#native-open"))
        click("#native-open")
        wait(
            "Aether read-only conflict view",
            lambda: d.execute('return !document.querySelector("#native-view").hidden'),
        )
        require(
            "Viewing native task history"
            in d.execute('return document.querySelector("#native-status").textContent'),
            "handover invariant failed: 'Viewing native task history' in d.execute('return document.querySelector(\"#native-status\").textContent')",
        )
        require(
            not enabled("#native-stop"),
            "handover invariant failed: not enabled('#native-stop')",
        )
        picture("03-aether-live-owner-refused")
        event("aether_live_owner_refused")
        click("#native-detach")
        wait(
            "Aether read-only view detached",
            lambda: d.execute('return document.querySelector("#native-view").hidden'),
        )
        session.focus("forge")
        ui._click(
            ui._visible("Close Tasks panel", role="push button"),
            label="forge_release_task_view",
        )
        time.sleep(0.7)
        require(
            session.host_processes["forge"].poll() is None,
            "handover invariant failed: session.host_processes['forge'].poll() is None",
        )
        session.focus("aether")
        wait("Aether Open task enabled after release", lambda: enabled("#native-open"))
        click("#native-open")
        wait("Aether current control", lambda: enabled("#native-stop"))
        current = snapshot()
        require(
            current["id"] == before["id"]
            and current["incarnation"] == before["incarnation"]
            and (current["runtime_epoch"] == before["runtime_epoch"]),
            "handover invariant failed: current['id'] == before['id'] and current['incarnation'] == before['incarnation'] and (current['runtime_epoch'] == before['runtime_epoch'])",
        )
        require(
            current["view"]["provider_thread_id"]
            == before["view"]["provider_thread_id"],
            "handover invariant failed: current['view']['provider_thread_id'] == before['view']['provider_thread_id']",
        )
        require(
            len(readfile("native-provider-starts")) == 1,
            "handover invariant failed: len(readfile('native-provider-starts')) == 1",
        )
        require(
            Path(f"/proc/{provider['pid']}").exists(),
            "handover invariant failed: Path(f\"/proc/{provider['pid']}\").exists()",
        )
        picture("04-aether-same-running-task")
        event("aether_took_control", snapshot=current, provider_pid=provider["pid"])
        session.focus("forge")
        ui._keys("ctrl+alt+shift+t")
        time.sleep(1.5)
        picture("05-forge-old-view")
        (out / "forge-old-view-accessibility.json").write_text(
            json.dumps(ui._probe_state({}), indent=2) + "\n"
        )
        event("forge_old_view_reopened")
        session.focus("aether")
        wait(
            "Aether actual pending approval",
            lambda: (
                d.execute(
                    'return document.querySelectorAll("#native-approvals button").length'
                )
                == 1
            ),
        )
        click("#native-approvals button")
        wait(
            "explicit decline completes original turn",
            lambda: d.execute(
                'return !document.querySelector("#native-followup-input").disabled'
            ),
        )
        require(
            readfile("native-approval-receipts") == [{"decision": "decline"}],
            "handover invariant failed: readfile('native-approval-receipts') == [{'decision': 'decline'}]",
        )
        d.type(
            "#native-followup-input",
            "AETHER_NATIVE_FOLLOWUP_WITNESS keep the same running task",
        )
        click("#native-followup-consent")
        click("#native-followup-send")
        wait("single actual follow-up", lambda: readfile("native-followup-prompts"))
        require(
            len(readfile("native-followup-prompts")) == 1,
            "handover invariant failed: len(readfile('native-followup-prompts')) == 1",
        )
        during = snapshot()
        require(
            during["id"] == before["id"]
            and during["runtime_epoch"] == before["runtime_epoch"],
            "handover invariant failed: during['id'] == before['id'] and during['runtime_epoch'] == before['runtime_epoch']",
        )
        require(
            len(readfile("native-provider-starts")) == 1,
            "handover invariant failed: len(readfile('native-provider-starts')) == 1",
        )
        (session.root / "native-followup-release").touch()
        wait(
            "follow-up response in actual Aether",
            lambda: (
                "AETHER_NATIVE_FOLLOWUP_RESPONSE"
                in d.execute(
                    'return document.querySelector("#native-output").textContent'
                )
            ),
        )
        final = snapshot()
        require(
            final["view"]["completed_turns"] == 2,
            "handover invariant failed: final['view']['completed_turns'] == 2",
        )
        require(
            final["view"]["provider_thread_id"] == provider["thread"],
            "handover invariant failed: final['view']['provider_thread_id'] == provider['thread']",
        )
        picture("06-aether-followup-complete")
        event(
            "same_agent_second_turn",
            snapshot=final,
            prompts=readfile("native-followup-prompts"),
        )
        require(
            not requests.exists() or not requests.read_text().strip(),
            "handover invariant failed: not requests.exists() or not requests.read_text().strip()",
        )
        report.update(
            passed=True,
            forge_pid=ui.pid,
            aether_pid=session.window_pids["aether"],
            task_id=task,
            incarnation=final["incarnation"],
            runtime_epoch=final["runtime_epoch"],
            provider=provider,
            provider_starts=readfile("native-provider-starts"),
            followups=readfile("native-followup-prompts"),
            approval_receipts=readfile("native-approval-receipts"),
        )
        click("#native-finish")
        wait(
            "explicit finish cleans provider",
            lambda: not snapshot()["ownership_locked"],
        )
        event("explicit_aether_finish")
    except BaseException as error:
        report["passed"] = False
        report["error"] = type(error).__name__ + ": " + str(error)
        (out / "traceback.log").write_text(traceback.format_exc())
        print(report["error"], flush=True)
        try:
            picture("failed")
        except Exception:
            pass
    finally:
        # Stop only a provider whose command line still names this private
        # fixture; pidfd prevents a reused numeric PID from being signalled.
        fixture_executable = os.fsencode(session.root / "bin/native-codex-fixture.py")
        for started in readfile("native-provider-starts"):
            with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                descriptor = os.pidfd_open(started["pid"])
                try:
                    command_line = (
                        Path(f"/proc/{started['pid']}/cmdline")
                        .read_bytes()
                        .split(b"\0")
                    )
                    if fixture_executable in command_line:
                        signal.pidfd_send_signal(descriptor, signal.SIGTERM)
                finally:
                    os.close(descriptor)
        try:
            session.close()
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            report["passed"] = False
            report["cleanup_error"] = str(error)

        def ignored(directory, names):
            return [
                name
                for name in names
                if name == "bin"
                or stat.S_ISSOCK(os.lstat(Path(directory) / name).st_mode)
            ]

        try:
            shutil.copytree(
                session.root,
                out / "private-session",
                dirs_exist_ok=True,
                symlinks=True,
                ignore=ignored,
            )
        except OSError as error:
            report["passed"] = False
            report["archive_error"] = str(error)
        (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candidate", "artifacts", "source-root", "shell", "wm"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument(
        "--shell-sha256", required=True, help="Frozen fixture shell SHA-256"
    )
    parser.add_argument("--wm-sha256", required=True, help="Frozen private WM SHA-256")
    parser.add_argument(
        "--output", type=Path, required=True, help="New private evidence directory"
    )
    parser.add_argument(
        "--systemd-runtime",
        type=Path,
        default=Path("/run/user") / str(os.getuid()),
        help="Existing user service bus for the fixture provider's supervised scope",
    )
    args = parser.parse_args()
    for name in (
        "candidate",
        "artifacts",
        "source_root",
        "shell",
        "wm",
        "systemd_runtime",
    ):
        setattr(args, name, getattr(args, name).resolve(strict=True))
    args.output = args.output.absolute()
    require(not args.output.exists(), "--output must be a new directory")
    provenance = verify_inputs(args)
    return int(not exercise(args, provenance)["passed"])


if __name__ == "__main__":
    raise SystemExit(main())
