#!/usr/bin/env python3
"""Author, review and explicitly retire a project DAG through actual Aether DOM input."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import sys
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
a = p.parse_args()
a.output.mkdir(mode=0o700, parents=True, exist_ok=False)
sys.dont_write_bytecode = True
sys.path.insert(0, str(a.coordinator_source / "tests"))
from native_windows import NativeSession, edit_setting
from native_eva_work_card import configure_provider
from native_eva_graphical_api import wire_frames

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
report = {"passed": False, "scope": __doc__, "binaries": session.binary_hashes}
try:
    configure_session(session, "aether")
    requests = configure_provider(session)
    session.start_display()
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
    repo = session.root / "project"
    repo.mkdir(mode=0o700)
    session.command("git", "init", "--quiet", str(repo))
    session.command(
        "git",
        "-C",
        str(repo),
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "fixture",
    )
    ui.run_failed_command(repo, profile=requests.parent)
    ui.wait_failed_fact(requests.parent)
    d = session.aether_driver
    for selector in ("#agent-workspace", "#workspace-native"):
        if not d.execute(
            "return document.querySelector(arguments[0]).open", [selector]
        ):
            d.click(selector + " > summary")
    wait(
        "native composer ready",
        lambda: d.execute(
            "return !document.querySelector('#native-repository').disabled && document.querySelector('#native-repository').getClientRects().length > 0"
        ),
    )
    d.type("#native-repository", str(repo))
    d.type("#native-title", "Plan project source")
    d.type("#native-goal", "Keep this reviewed fixture task unsent")
    d.click("#native-save-draft")
    wait(
        "saved source task",
        lambda: d.execute(
            "return document.querySelector('#native-status').textContent.includes('Task draft saved')"
        ),
    )
    d.click("#workspace-mission > summary")
    wait(
        "eligible Mission source",
        lambda: d.execute("return !document.querySelector('#mission-new').disabled"),
    )
    d.type("#mission-title", "Plan GUI fixture project")
    d.type("#mission-goal", "Verify explicit project DAG actions")
    d.type("#mission-repository", "fixture/plans")
    d.click("#mission-new")
    wait(
        "saved project Mission",
        lambda: d.execute(
            "return document.querySelector('#mission-selected-title').textContent === 'Plan GUI fixture project'"
        ),
    )
    ui.open_work_card()
    d.click("#eva-details > summary")
    d.click("#eva-project-list")
    wait(
        "verified project choice",
        lambda: d.execute(
            "return document.querySelector('#eva-project-choices').options.length === 2"
        ),
    )
    d.type("#eva-project-choices", "\ue010")
    d.click("#eva-project-bind")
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
    d.click("#eva-plans > summary")
    wait(
        "loaded plan catalog",
        lambda: d.execute(
            "return !document.querySelector('#eva-plan-add').disabled && !document.querySelector('#eva-plan-save').disabled"
        ),
    )
    d.click("#eva-plan-author > summary")

    def field(index, name, text):
        d.type(f'#eva-plan-draft fieldset:nth-of-type({index}) [name="{name}"]', text)

    field(1, "plan-task-id", "build")
    field(1, "plan-task-goal", "Build the reviewed fixture")
    d.click("#eva-plan-add")
    field(2, "plan-task-id", "verify")
    field(2, "plan-task-goal", "Verify the reviewed fixture")
    field(2, "plan-task-dependencies", "build")
    field(2, "plan-task-role", "\ue011\ue015\ue015\ue015")
    d.click("#eva-plan-save")
    wait(
        "saved plan catalog",
        lambda: d.execute(
            "return document.querySelector('#eva-plans-list').options.length === 1 && !document.querySelector('#eva-plans-review').disabled"
        ),
    )
    plan = d.execute("return document.querySelector('#eva-plans-list').value")
    d.click("#eva-plans-review")
    wait(
        "two reviewed nodes",
        lambda: d.execute(
            "return document.querySelectorAll('#eva-plan-nodes article').length === 2"
        ),
    )
    assert d.execute("return document.querySelector('#eva-plan-retire').disabled")
    assert not requests.exists() or not requests.read_text().strip()
    session.command("import", "-window", "root", str(a.output / "reviewed-plan.png"))
    d.click("#eva-plan-retire-consent")
    d.click("#eva-plan-retire")
    wait(
        "retired empty catalog",
        lambda: d.execute(
            "return document.querySelector('#eva-plans-list').options.length === 0 && document.querySelector('#eva-plan-review').hidden"
        ),
    )
    assert not requests.exists() or not requests.read_text().strip()
    frames = [
        frame
        for _, _, frame in wire_frames(wire.read_text(errors="replace").splitlines())
    ]
    creates = [f for f in frames if f.get("type") == "plan_create"]
    retires = [f for f in frames if f.get("type") == "plan_retire"]
    assert len(creates) == len(retires) == 1
    graph = json.loads(creates[0]["plan_json"])
    assert [
        (node["id"], node["role"], node["dependencies"]) for node in graph["tasks"]
    ] == [("build", "coding", []), ("verify", "testing", ["build"])]
    assert (
        creates[0]["context"] == retires[0]["context"]
        and creates[0]["context"]["project_id"]
    )
    assert retires[0]["plan_id"] == plan and len(retires[0]["digest"]) == 64
    (a.output / "plan-ipc.json").write_text(
        json.dumps({"create": creates[0], "retire": retires[0]}, indent=2) + "\n"
    )
    report.update(
        passed=True,
        plan_id=plan,
        context=creates[0]["context"],
        retirement_digest=retires[0]["digest"],
        provider_requests=0,
        explicit_retirement_review=True,
    )
except Exception as error:
    report["error"] = repr(error)
    raise
finally:
    session.close()
    (a.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
