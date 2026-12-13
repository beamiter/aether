#!/usr/bin/env python3
"""Bind and explicitly execute a project DAG node through real native task evidence."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import sys
import shlex
import subprocess
import sqlite3
from types import SimpleNamespace

from eva_fixture import prepare_eva_fixture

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
p.add_argument(
    "--receiver-binary",
    "--forge-binary",
    "--gtk-binary",
    type=Path,
    help="optional exact native receiver for verified plan transfer",
)
p.add_argument(
    "--gtk-plan-editor", type=Path, help="exact native GTK accessibility helper"
)
p.add_argument(
    "--receiver-app", "--gtk-app", choices=("anvil", "ember", "forge", "frost"), default="forge"
)
a = p.parse_args()
gtk_receiver = a.receiver_app in ("anvil", "forge")
if a.receiver_binary and gtk_receiver and not a.gtk_plan_editor:
    p.error("GTK receivers require --gtk-plan-editor")
a.output.mkdir(mode=0o700, parents=True, exist_ok=False)
sys.dont_write_bytecode = True
sys.path.insert(0, str(a.coordinator_source / "tests"))
from native_windows import NativeSession, edit_setting
from native_eva_work_card import configure_provider
from native_eva_graphical_api import wire_frames
from cognition_contracts import envelope

creation = a.core_source / "tests/terminal-family/eva-draft/creation"
sys.path.insert(0, str(creation))
from aether_ui import AetherCreationUI, configure_session

support = runpy.run_path(str(creation.parent / "native.py"))
wait = support["wait_for"]
session = support["private_session_type"](NativeSession, edit_setting)(
    SimpleNamespace(
        host=[("aether", a.binary)]
        + ([(a.receiver_app, a.receiver_binary)] if a.receiver_binary else []),
        daemon=a.daemon,
        wm=a.wm,
        shell=a.jsh,
        renderer="cairo",
        compositor="glx",
        screen="1840x1200" if a.receiver_binary and a.receiver_app == "frost" else "1600x1050",
        frame_sync=True,
        task_canvas=False,
        performance_run=True,
        aether_fixtures=Path(__file__).with_name("test-two-local-webkit.py"),
    )
)
script = Path(__file__).resolve()
drivers = [script, creation / "aether_ui.py"]
if a.receiver_binary:
    drivers.append(script.with_name("eva-plan-transfer-native.py"))
    if not gtk_receiver:
        drivers.extend([script.with_name("eva_plan_transfer_rust.py"), creation / "rust_ui.py"])
report = {
    "passed": False, "scope": __doc__, "binaries": session.binary_hashes,
    "driver_sha256": {str(path.resolve()): hashlib.sha256(path.read_bytes()).hexdigest() for path in drivers},
}
try:
    if a.receiver_binary:
        transfer = runpy.run_path(str(Path(__file__).with_name("eva-plan-transfer-native.py")))
        transfer["configure_receiver"](session, a.receiver_app)
    configure_session(session, "aether")
    requests = configure_provider(session)
    fixtures = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
    native_repo, baseline = fixtures["prepare_native_task"](
        session.root, session.env, session.root / "bin"
    )
    session.start_display()
    host_log = (a.output / "workspace.log").open("wb")
    runtime = Path("/run/user") / str(os.getuid())
    native_host = subprocess.Popen(
        [str(session.binaries["aether"]), "--jterm-session-host"],
        env=dict(
            session.env,
            XDG_RUNTIME_DIR=str(runtime),
            DBUS_SESSION_BUS_ADDRESS=f"unix:path={runtime}/bus",
        ),
        stdout=host_log,
        stderr=host_log,
        start_new_session=True,
    )
    session.processes.append(native_host)
    endpoint = Path(session.env["JTERM_WORKSPACE_STATE_DIR"]) / "run/host.sock"
    wait("native Workspace listener", endpoint.is_socket)
    wire = a.output / "coordinator-ipc.strace"
    session.daemon = session.launch(
        "daemon",
        [
            "/usr/bin/strace",
            "-f",
            "-yy",
            "-s",
            "65536",
            "-e",
            "trace=recvfrom,sendto,read,write",
            "-o",
            str(wire),
            str(session.binaries["jcompaniond"]),
            str(requests.parent),
        ],
    )
    wait("coordinator listener", (session.root / "eva.sock").is_socket)
    prepare_eva_fixture(session, wait)
    session.launch_host(0, instance="original")
    ui = AetherCreationUI(session, "aether", instance="original")
    repo = native_repo
    ui.run_failed_command(repo, profile=requests.parent)
    ui.wait_failed_fact(requests.parent)
    d = session.aether_driver

    def click(selector):
        d.execute(
            "document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'})",
            [selector],
        )
        d.click(selector)

    for selector in ("#agent-workspace", "#workspace-native"):
        if not d.execute(
            "return document.querySelector(arguments[0]).open", [selector]
        ):
            click(selector + " > summary")
    wait(
        "native composer ready",
        lambda: d.execute(
            "return !document.querySelector('#native-repository').disabled && document.querySelector('#native-repository').getClientRects().length > 0"
        ),
    )
    d.type("#native-repository", str(repo))
    d.type("#native-title", "Plan project source")
    d.type("#native-goal", "Keep this reviewed fixture task unsent")
    click("#native-save-draft")
    wait(
        "saved source task",
        lambda: d.execute(
            "return document.querySelector('#native-status').textContent.includes('Task draft saved')"
        ),
    )
    click("#workspace-mission > summary")
    wait(
        "eligible Mission source",
        lambda: d.execute("return !document.querySelector('#mission-new').disabled"),
    )
    d.type("#mission-title", "Plan GUI fixture project")
    d.type("#mission-goal", "Verify explicit project DAG actions")
    d.type("#mission-repository", "fixture/plans")
    click("#mission-new")
    wait(
        "saved project Mission",
        lambda: d.execute(
            "return document.querySelector('#mission-selected-title').textContent === 'Plan GUI fixture project'"
        ),
    )
    click("#native-detach")
    wait(
        "seed draft view detached",
        lambda: d.execute("return document.querySelector('#native-view').hidden"),
    )
    ui.open_work_card()
    click("#eva-details > summary")
    click("#eva-project-list")
    wait(
        "verified project choice",
        lambda: d.execute(
            "return document.querySelector('#eva-project-choices').options.length === 2"
        ),
    )
    d.type("#eva-project-choices", "\ue010")
    click("#eva-project-bind")
    wait(
        "project bound",
        lambda: d.execute(
            "return document.querySelector('#eva-sources').textContent.includes('Project · Plan GUI fixture project')"
        ),
    )
    wait(
        "project plan controls",
        lambda: d.execute("return !document.querySelector('#eva-plans').hidden"),
    )
    click("#eva-plans > summary")
    wait(
        "loaded plan catalog",
        lambda: d.execute(
            "return !document.querySelector('#eva-plan-add').disabled && !document.querySelector('#eva-plan-save').disabled"
        ),
    )
    click("#eva-plan-author > summary")

    def field(index, name, text):
        d.type(f'#eva-plan-draft fieldset:nth-of-type({index}) [name="{name}"]', text)

    field(1, "plan-task-id", "build")
    field(1, "plan-task-goal", "Build the reviewed fixture")
    click("#eva-plan-add")
    field(2, "plan-task-id", "verify")
    field(2, "plan-task-goal", "Verify the reviewed fixture")
    field(2, "plan-task-dependencies", "build")
    field(2, "plan-task-role", "\ue011\ue015\ue015\ue015")
    click("#eva-plan-save")
    wait(
        "saved plan catalog",
        lambda: d.execute(
            "return document.querySelector('#eva-plans-list').options.length === 1 && !document.querySelector('#eva-plans-review').disabled"
        ),
    )
    plan = d.execute("return document.querySelector('#eva-plans-list').value")
    click("#eva-plans-review")
    wait(
        "two reviewed nodes",
        lambda: d.execute(
            "return document.querySelectorAll('#eva-plan-nodes article').length === 2"
        ),
    )
    assert not requests.exists() or not requests.read_text().strip()
    click("#eva-close")
    click("#terminal-tab")
    d.type("#ime-input", "false\ue007")

    def project_failure():
        path = requests.parent / "dialogue-index.json"
        if path.exists():
            return next(
                (
                    row
                    for row in json.loads(path.read_text())["results"]
                    if row["status"] == "failed" and row.get("project_id")
                ),
                None,
            )

    fact = wait("new project-scoped shell failure", project_failure)
    target = "task:" + fact["task_id"]
    decision = dict(
        mode="offer_help",
        utterance="Review the fixture repair task.",
        gesture=None,
        attention_ref=target,
        evidence_refs=[f"evt:{target}:{fact['revision']}:failed"],
        proposal=dict(
            kind="offer_agent_task",
            target_ref=target,
            summary="Investigate the failed fixture command. Review the fixture approval.",
        ),
        memory_candidates=[],
        explanation="Explicit local fixture intent.",
    )
    (requests.parent / "provider-fixture-responses.json").write_text(
        json.dumps([{"status": 200, "body": envelope(decision)}])
    )
    click("#eva-open")
    d.type("#eva-message", "Prepare the selected project plan task draft.")
    click("#eva-send")
    wait(
        "task suggestion for plan",
        lambda: d.execute(
            "return document.querySelector('#eva-plan-proposal').options.length > 1"
        ),
    )
    if not d.execute("return document.querySelector('#eva-plans').open"):
        click("#eva-plans > summary")
    click("#eva-plans-refresh")
    wait(
        "current plan catalog",
        lambda: d.execute(
            "return !document.querySelector('#eva-plans-review').disabled"
        ),
    )
    click("#eva-plans-review")
    wait(
        "ready node selection",
        lambda: d.execute(
            "return !document.querySelector('#eva-plan-node').disabled && document.querySelector('#eva-plan-node').getClientRects().length > 0"
        ),
    )
    d.type("#eva-plan-node", "\ue011\ue015")
    d.type("#eva-plan-proposal", "\ue010")
    assert not (session.root / "native-provider-starts").exists()
    click("#eva-plan-bind")
    wait(
        "acknowledged exact plan binding",
        lambda: d.execute(
            "return document.querySelector('#eva-plan-bound').textContent.trim().length > 0 && !document.querySelector('#eva-plan-approve').disabled"
        ),
    )
    assert not (requests.parent / "operations.json").exists()
    d.execute(
        "document.querySelector('#eva-plan-approve').scrollIntoView({block:'center',inline:'nearest'})"
    )
    click("#eva-plan-approve")
    if d.execute("return document.querySelector('#eva-plans').open"):
        click("#eva-plans > summary")
    if not d.execute("return document.querySelector('#eva-attention').open"):
        click("#eva-attention > summary")
    open_button = ui._attention_button("Open task composer")
    click(open_button["selector"])
    wait(
        "reviewed task composer",
        lambda: d.execute(
            "return !document.querySelector('#native-save-draft').disabled"
        ),
    )
    d.clear("#native-repository")
    d.type("#native-repository", str(repo))
    counter = session.root / "native-verification-count"
    vim = Path("/usr/bin/vim").resolve(strict=True)
    vim_check = "if getline(1) !=# 'edited inside the native fixture worktree' | cquit 7 | endif"
    vim_command = shlex.join(
        [
            str(vim),
            "-u",
            "NONE",
            "-U",
            "NONE",
            "-i",
            "NONE",
            "-n",
            "-es",
            "-c",
            vim_check,
            "-c",
            "qa!",
            "tracked.txt",
        ]
    )
    recipe = (
        f"printf 'run\\n' >> {shlex.quote(str(counter))} && {vim_command} "
        "&& printf 'AETHER_EVA_VERIFICATION_PASSED\\n'"
    )
    report["vim"] = {
        "path": str(vim),
        "sha256": hashlib.sha256(vim.read_bytes()).hexdigest(),
        "command": vim_command,
        "mode": "clean Ex read/validate without writing",
    }
    d.type("#native-verification-recipe", recipe)
    assert not (session.root / "native-provider-starts").exists()
    click("#native-save-draft")

    def saved_binding():
        path = requests.parent / "operations.json"
        if path.exists():
            return next(
                (
                    row
                    for row in json.loads(path.read_text())["records"]
                    if row["op"]["tool"] == "agent.handoff"
                    and row["binding"].get("created")
                ),
                None,
            )

    saved = wait("original saved operation binding", saved_binding)
    assert (
        saved["op"]["receipt"] is None
        and not (session.root / "native-provider-starts").exists()
    )

    def command(kind, values):
        return fixtures["workspace_command"](endpoint, kind, values)

    verification = runpy.run_path(
        str(Path(__file__).with_name("eva-handoff-verification.py"))
    )
    checked = verification["exercise"](
        d,
        fixtures["wait_for"],
        session.root,
        requests.parent,
        saved,
        (repo, baseline, command, recipe),
    )
    click("#eva-open")
    if not d.execute("return document.querySelector('#eva-plans').open"):
        click("#eva-plans > summary")
    click("#eva-plans-refresh")
    wait(
        "plan review available",
        lambda: d.execute(
            "return !document.querySelector('#eva-plans-review').disabled"
        ),
    )
    click("#eva-plans-review")
    wait(
        "verified dependent ready",
        lambda: d.execute(
            "return document.querySelector('#eva-plan-nodes').textContent.includes('verify · Ready')"
        ),
    )
    proof = json.loads((requests.parent / "plans.json").read_text())
    (a.output / "saved-plans.json").write_text(json.dumps(proof, indent=2) + "\n")
    (a.output / "operation-ledger.json").write_bytes(
        (requests.parent / "operations.json").read_bytes()
    )
    frames = [
        frame
        for _, _, frame in wire_frames(wire.read_text(errors="replace").splitlines())
    ]
    created = next(frame for frame in frames if frame.get("type") == "plan_create")
    project_id = created["context"]["project_id"]
    memory_text = (
        f"Verified plan {plan}, node build, operation {checked['operation_id']}, "
        f"task {checked['task_id']}, validation {checked['verification_run_id']}. "
        "Real Vim checked the exact worktree, then the user accepted the task."
    )
    database = requests.parent / "memory.sqlite"

    def stored_memory():
        with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as db:
            return db.execute(
                "SELECT scope,key,value,revision FROM entries WHERE key=?",
                ("verified-plan-run",),
            ).fetchall()

    assert stored_memory() == []
    if not d.execute("return document.querySelector('#eva-details').open"):
        click("#eva-details > summary")
    d.type("#eva-memory-scope", "\ue010")
    assert (
        d.execute("return document.querySelector('#eva-memory-scope').value")
        == "project"
    )
    d.type("#eva-memory-key", "verified-plan-run")
    d.type("#eva-memory-value", memory_text)
    click("#eva-memory-edit button[type=submit]")
    wait(
        "exact project memory review",
        lambda: d.execute(
            "return document.querySelector('#eva-memory-review-text').textContent.includes(arguments[0])",
            [memory_text],
        ),
    )
    assert stored_memory() == []
    click("#eva-memory-approve")
    wait("reviewed project memory saved", stored_memory)
    [(scope, key, value, revision)] = stored_memory()
    assert (scope, key, value) == (
        "project:" + project_id,
        "verified-plan-run",
        memory_text,
    )
    wait(
        "same project memory visible",
        lambda: d.execute(
            "return document.querySelector('#eva-memory-items').textContent.includes(arguments[0])",
            [memory_text],
        ),
    )
    (a.output / "reviewed-project-memory.json").write_text(
        json.dumps(
            {"scope": scope, "key": key, "value": value, "revision": revision}, indent=2
        )
        + "\n"
    )
    assert len(requests.read_text().splitlines()) == 1
    if a.receiver_binary:
        report["native_transfer"] = transfer["exercise"](
            session, d, project_id, plan, checked, a, a.output, wait
        )
    report.update(
        passed=True,
        plan_id=plan,
        provider_requests=1,
        task_provider_starts=1,
        verified_operation=checked,
        dependent_ready_after_checked_acceptance=True,
        exact_project_memory_saved_only_after_review=True,
    )
except Exception as error:
    report["error"] = repr(error)
    if "d" in globals():
        report["eva_status"] = d.execute(
            "return document.querySelector('#eva-status').textContent"
        )
        session.command(
            "import", "-window", "root", str(a.output / "failure.png"), check=False
        )
    raise
finally:
    session.close()
    (a.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
