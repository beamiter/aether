#!/usr/bin/env python3
"""Real Aether/jsh failed-command review and explicit Send to a fixture Provider."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import sys
from types import SimpleNamespace

p = argparse.ArgumentParser(description=__doc__)
for name in (
    "binary",
    "daemon",
    "wm",
    "jsh",
    "core-source",
    "coordinator-source",
    "output",
):
    p.add_argument("--" + name, type=Path, required=True)
a = p.parse_args()
a.output.mkdir(mode=0o700, parents=True, exist_ok=False)
sys.dont_write_bytecode = True
sys.path.insert(0, str(a.coordinator_source / "tests"))
from native_windows import NativeSession, edit_setting
from native_eva_work_card import configure_provider

creation = a.core_source / "tests/terminal-family/eva-draft/creation"
sys.path.insert(0, str(creation))
from aether_ui import AetherCreationUI, configure_session

support = runpy.run_path(str(creation.parent / "native.py"))
wait = support["wait_for"]

session = support["private_session_type"](NativeSession, edit_setting)(
    SimpleNamespace(
        host=[("aether", a.binary)],
        daemon=a.daemon,
        wm=a.wm,
        shell=a.jsh,
        renderer="cairo",
        compositor="glx",
        screen="1600x1050",
        frame_sync=True,
        task_canvas=False,
        performance_run=True,
        aether_fixtures=Path(__file__).with_name("test-two-local-webkit.py"),
    )
)
report = dict(passed=False, scope=__doc__, binaries=session.binary_hashes)
try:
    configure_session(session, "aether")
    request_log = configure_provider(session)
    session.start_display()
    session.daemon = session.launch(
        "daemon", [str(session.binaries["jcompaniond"]), str(request_log.parent)]
    )
    wait("coordinator socket", (session.root / "eva.sock").is_socket)
    session.launch_host(0, instance="original")
    ui = AetherCreationUI(session, "aether", instance="original")
    repository = session.root / "review-repository"
    repository.mkdir(mode=0o700)
    ui.run_failed_command(repository, profile=request_log.parent)
    fact = ui.wait_failed_fact(request_log.parent)
    journal = Path(session.env["XDG_STATE_HOME"]) / "jsh/executions.jsonl"
    rows = [json.loads(line) for line in journal.read_text().splitlines()]
    starts = [
        row
        for row in rows
        if row.get("event") == "start"
        and str(session.root / "bin" / f"eva-draft-source-{ui.pid}")
        in row.get("command", "")
    ]
    assert len(starts) == 1
    start = starts[0]
    finishes = [
        row for row in rows if row.get("event") == "finish" and row["id"] == start["id"]
    ]
    assert len(finishes) == 1 and finishes[0]["exit_code"] == 7
    assert (
        start["started_at_ms"] <= finishes[0]["ended_at_ms"] <= fact["observed_at_ms"]
    )
    assert finishes[0]["cwd_after"] == str(repository)
    shutil.copyfile(journal, a.output / "jsh-executions.jsonl")
    ui.open_work_card()
    driver = session.aether_driver
    wait(
        "failed command review enabled",
        lambda: driver.execute(
            "return !document.querySelector('#eva-review-failed-command').hidden && !document.querySelector('#eva-review-failed-command').disabled"
        ),
    )
    driver.click("#eva-review-failed-command")
    wait(
        "actual reviewed command output",
        lambda: driver.execute(
            "return !document.querySelector('#eva-selection').hidden && document.querySelector('#eva-selection-text').textContent.includes('EVA_DRAFT_CREATION_REAL_SHELL_FAILURE')"
        ),
    )
    preview = driver.execute(
        "return document.querySelector('#eva-selection-text').textContent"
    )
    (a.output / "preview.txt").write_text(preview)
    assert preview.strip() == "EVA_DRAFT_CREATION_REAL_SHELL_FAILURE"
    assert (
        fact["status"] == "failed" and ui.source["receipt"]["intended_exit_code"] == 7
    )
    assert not request_log.exists() or not request_log.read_text().strip()
    (a.output / "preview.txt").write_text(preview)
    session.command("import", "-window", "root", str(a.output / "before-send.png"))
    driver.click("#eva-send")
    wait(
        "one fixture Provider request",
        lambda: request_log.exists() and len(request_log.read_text().splitlines()) == 1,
    )
    request = json.loads(request_log.read_text().splitlines()[0])
    snapshot = json.loads(request["input"][2]["content"][0]["text"])[
        "untrusted_world_snapshot"
    ]
    selected = snapshot["untrusted_selected_text"]
    assert selected["text"] == preview and selected["evidence_id"].startswith("sel:")
    wait(
        "visible response",
        lambda: driver.execute(
            "return document.querySelector('#eva-replies').textContent.includes('Native keys received.')"
        ),
    )
    assert len(request_log.read_text().splitlines()) == 1
    (a.output / "provider-request.json").write_text(
        json.dumps(request, indent=2) + "\n"
    )
    session.command("import", "-window", "root", str(a.output / "after-send.png"))
    report.update(
        passed=True,
        fact=fact,
        preview_sha256=hashlib.sha256(preview.encode()).hexdigest(),
        provider_requests=1,
        explicit_review_before_send=True,
        exact_reviewed_context=True,
        shell_execution_id=start["id"],
        shell_sequence=start["seq"],
        shell_exit_code=finishes[0]["exit_code"],
        real_jsh_foreground_receipt=ui.source["receipt"],
    )
except Exception as error:
    report["error"] = repr(error)
    raise
finally:
    if "ui" in globals():
        shutil.copytree(ui.directory, a.output / "native-ui")
    session.close()
    (a.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
