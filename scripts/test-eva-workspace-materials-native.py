#!/usr/bin/env python3
"""Review a real saved Workspace context and explicitly send it to Eva."""
import argparse
import json
from pathlib import Path
import runpy
import sys
import time
import socket
from types import SimpleNamespace

try:
    import tomllib
except ModuleNotFoundError:
    import tomli
    sys.modules["tomllib"] = tomli

parser = argparse.ArgumentParser(description=__doc__)
for name in ("binary", "daemon", "core-source", "coordinator-source", "wm", "jsh", "output"):
    parser.add_argument("--" + name, type=Path, required=True)
parser.add_argument("--full-budget", action="store_true",
                    help="Review the complete 64 KiB visible packet using the synthetic Provider")
source_root = Path(__file__).resolve().parents[1]
args = parser.parse_args()
args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
sys.dont_write_bytecode = True
sys.path.insert(0, str(args.coordinator_source / "tests"))
from native_windows import NativeSession, edit_setting
from native_eva_work_card import configure_provider
from native_eva_graphical_api import wire_frames
creation = args.core_source / "tests/terminal-family/eva-draft/creation"
sys.path.insert(0, str(creation))
from aether_ui import AetherCreationUI, configure_session
support = runpy.run_path(str(creation.parent / "native.py"))
wait = support["wait_for"]
session = support["private_session_type"](NativeSession, edit_setting)(SimpleNamespace(
    host=[("aether", args.binary)], daemon=args.daemon, wm=args.wm, shell=args.jsh,
    renderer="cairo", compositor="glx", screen="1600x1200", frame_sync=True,
    task_canvas=False, performance_run=True,
    aether_fixtures=source_root / "scripts/test-two-local-webkit.py",
))
report = {"passed": False, "scope": __doc__, "binaries": session.binary_hashes, "root": str(session.root)}


def provider_requests():
    return [json.loads(line) for line in requests.read_text().splitlines()] if requests.exists() else []


def shown_text(selector):
    return driver.execute("return document.querySelector(arguments[0]).textContent", [selector])


def click(selector):
    driver.click(selector)


def section(selector):
    if not driver.execute("return document.querySelector(arguments[0]).open", [selector]):
        click(selector + " > summary")


def frames():
    return list(wire_frames(wire.read_text(errors="replace").splitlines()))


def workspace_request(command):
    endpoint = session.root / "workspace-state/run/host.sock"
    with socket.socket(socket.AF_UNIX) as stream:
        stream.settimeout(10)
        stream.connect(str(endpoint))
        stream.sendall(json.dumps({"Command": {"version": 2, "command": command}}).encode() + b"\n")
        with stream.makefile("rb") as reader:
            reply = json.loads(reader.readline(12 * 1024 * 1024 + 1))
    assert "Ok" in reply.get("Reply", {}), reply
    return reply["Reply"]["Ok"]


try:
    configure_session(session, "aether")
    requests = configure_provider(session)
    if args.full_budget:
        provider_path = requests.parent / "provider.json"
        provider = json.loads(provider_path.read_text())
        provider["daily_budget_usd"] = 5
        provider_path.write_text(json.dumps(provider))
        provider_path.chmod(0o600)
    session.start_display()
    wire = args.output / "coordinator-ipc.strace"
    session.daemon = session.launch("daemon", [
        "/usr/bin/strace", "-f", "-yy", "-s", "524288",
        "-e", "trace=recvfrom,sendto,read,write", "-o", str(wire),
        str(session.binaries["jcompaniond"]), str(requests.parent),
    ])
    wait("coordinator listener", (session.root / "eva.sock").is_socket)
    session.launch_host(0, instance="original")
    ui = AetherCreationUI(session, "aether", instance="original")
    repo = session.root / "project"
    repo.mkdir(mode=0o700)
    session.command("git", "init", "--quiet", str(repo))
    session.command("git", "-C", str(repo), "-c", "user.name=Fixture",
                    "-c", "user.email=fixture@example.invalid", "commit", "--quiet",
                    "--allow-empty", "-m", "fixture")
    ui.run_failed_command(repo, profile=requests.parent)
    ui.wait_failed_fact(requests.parent)
    driver = session.aether_driver
    section("#agent-workspace")
    section("#workspace-native")
    wait("native composer", lambda: driver.execute("return !document.querySelector('#native-repository').disabled"))
    driver.type("#native-repository", str(repo))
    driver.type("#native-title", "Material review source")
    driver.type("#native-goal", "Keep this reviewed source task unsent")
    click("#native-save-draft")
    wait("saved task", lambda: "Task draft saved" in shown_text("#native-status"))
    section("#workspace-mission")
    wait("eligible Mission source", lambda: driver.execute("return !document.querySelector('#mission-new').disabled"))
    driver.type("#mission-title", "Material GUI fixture project")
    driver.type("#mission-goal", "Review exact saved project materials")
    driver.type("#mission-repository", "fixture/materials")
    click("#mission-new")
    wait("saved project Mission", lambda: shown_text("#mission-selected-title") == "Material GUI fixture project")

    ui.open_work_card()
    section("#eva-details")
    click("#eva-project-list")
    wait("project choice", lambda: driver.execute("return document.querySelector('#eva-project-choices').options.length === 2"))
    driver.type("#eva-project-choices", "\ue010")
    click("#eva-project-bind")
    wait("project bound", lambda: "Project · Material GUI fixture project" in shown_text("#eva-sources"))
    click("#eva-close")

    section("#native-context")
    wait("context loaded", lambda: not driver.execute("return document.querySelector('#native-context-goal').disabled"))
    goal = "Explain this reviewed project context."
    note = "Native reviewed material 中文 <script>literal only</script>."
    driver.clear("#native-context-goal")
    driver.type("#native-context-goal", goal)
    driver.type("#native-context-completed", "A real task and Mission were saved.")
    driver.type("#native-context-remaining", "Review this exact context.")
    driver.type("#native-context-constraints", "No command execution or memory write.")
    driver.type("#native-context-note", note)
    click("#native-context-save")
    wait("context saved", lambda: "Context saved at revision" in shown_text("#native-context-status"))
    saved = shown_text("#native-context-status")
    assert not provider_requests(), "Provider called before material review"
    click("#native-context-eva")
    wait("exact material preview", lambda: driver.execute(
        "return !document.querySelector('#eva-workspace-context').hidden && "
        "document.querySelector('#eva-workspace-body').textContent.includes(arguments[0])", [note]))
    preview = shown_text("#eva-workspace-body")
    for fragment in (goal, note, "Conversation ·", "revision", "Project ·", "Task note", "Authored material"):
        assert fragment in preview, (fragment, preview)
    wait("review ready for independent question", lambda: not driver.execute("return document.querySelector('#eva-workspace-question').disabled"))
    assert driver.execute("return document.querySelector('#eva-workspace-send').disabled")
    assert not provider_requests(), "Preview called Provider"
    click("#eva-workspace-cancel")
    wait("cancelled material preview hidden", lambda: driver.execute("return document.querySelector('#eva-workspace-context').hidden"))
    assert not provider_requests(), "Cancelling material review called Provider"
    click("#eva-close")
    click("#native-context-eva")
    wait("fresh material preview", lambda: driver.execute(
        "return !document.querySelector('#eva-workspace-context').hidden && "
        "document.querySelector('#eva-workspace-body').textContent.includes(arguments[0])", [note]))
    assert shown_text("#eva-workspace-body") == preview
    driver.type("#eva-workspace-question", "Explain the saved note and its provenance.")
    wait("material submission enabled", lambda: not driver.execute("return document.querySelector('#eva-workspace-send').disabled"))
    begins = [body for _, direction, body in frames() if direction == "received" and body.get("type") == "workspace_context_begin"]
    assert begins
    conversation = begins[-1]["conversation"]
    context = workspace_request({"ReadContext": {"id": conversation}})["Context"]["context"]
    original_revision = context["revision"]
    context["constraints"] += " The owner revised this packet after preview."
    if args.full_budget:
        visible = sum(len(context[field].encode()) for field in ("goal", "completed", "remaining", "constraints"))
        visible += sum(len(material["label"].encode()) for material in context["materials"])
        visible += sum(len(material["text"].encode()) for material in context["materials"][1:])
        prefix, suffix = note + "\n", "\nEND_OF_REVIEWED_MATERIAL"
        note = prefix + "x" * (65536 - visible - len(prefix.encode()) - len(suffix.encode())) + suffix
        context["materials"][0]["text"] = note
        assert visible + len(note.encode()) == 65536
    saved_reply = workspace_request({"SaveContext": {
        "id": conversation, "expected_revision": original_revision, "context": context,
    }})["Context"]["context"]
    assert saved_reply["revision"] == original_revision + 1
    click("#eva-workspace-send")
    wait("stale material approval visibly refused", lambda: "Materials changed" in shown_text("#eva-status"))
    assert not provider_requests(), "Old material approval sent a Provider request"
    report["stale_owner_revision_refused"] = True
    report["external_owner_update"] = saved_reply
    click("#eva-close")
    click("#native-context-reload")
    wait("current owner revision reloaded", lambda: f"revision {saved_reply['revision']}" in shown_text("#native-context-status"))
    click("#native-context-eva")
    wait("fresh owner packet visible", lambda: driver.execute(
        "return !document.querySelector('#eva-workspace-context').hidden && "
        "document.querySelector('#eva-workspace-body').textContent.includes('owner revised this packet')"))
    preview = shown_text("#eva-workspace-body")
    driver.type("#eva-workspace-question", "Explain the saved note and its provenance.")
    wait("fresh packet approval enabled", lambda: not driver.execute("return document.querySelector('#eva-workspace-send').disabled"))
    driver.click("#eva-workspace-body")
    time.sleep(.2)
    session.command("import", "-window", "root", str(args.output / "before-send.png"))
    driver.type("#eva-workspace-body", "\ue010")
    wait("reviewed material tail is reachable", lambda: driver.execute(
        "const b=document.querySelector('#eva-workspace-body'); "
        "return b.scrollTop + b.clientHeight >= b.scrollHeight - 2;"))
    session.command("import", "-window", "root", str(args.output / "review-material-end.png"))
    click("#eva-workspace-send")
    wait("one Provider request", lambda: len(provider_requests()) == 1)
    wait("native reply", lambda: "Native keys received." in shown_text("#eva-replies"))
    [request] = provider_requests()
    material_blocks = []
    for item in request["input"]:
        if item.get("role") != "user":
            continue
        for content in item.get("content", []):
            try:
                value = json.loads(content.get("text", ""))
            except (ValueError, TypeError):
                continue
            if "untrusted_workspace_context" in value:
                material_blocks.append(value["untrusted_workspace_context"])
    assert len(material_blocks) == 1, request
    evidence = material_blocks[0]
    packet = evidence["packet"]
    assert packet["goal"] == goal and packet["materials"][0]["text"] == note
    assert packet["revision"] == saved_reply["revision"] and packet["project_id"] and packet["conversation"]
    assert packet["materials"][0]["source"] is None and packet["materials"][0]["kind"] == "Note"
    traced = frames()
    starts = [body for _, direction, body in traced if direction == "received" and body.get("type") == "dialogue_start_workspace"]
    assert len(starts) == 1
    cancellations = [body for _, direction, body in traced if direction == "received"
                     and body.get("type") == "workspace_context_cancel"]
    assert cancellations and all(body["packet_id"] != starts[0]["packet_id"] for body in cancellations)
    assert starts[0]["digest"] == evidence["digest"] and starts[0]["review_id"] == evidence["review_id"]
    assert starts[0]["context"] == evidence["context"]
    assert driver.execute("return document.querySelector('#eva-workspace-context').hidden")
    driver.type("#eva-message", "Now answer this ordinary follow-up.")
    click("#eva-send")
    wait("ordinary follow-up request", lambda: len(provider_requests()) == 2)
    wait("ordinary follow-up reply", lambda: "Configured keys received." in shown_text("#eva-replies"))
    assert "untrusted_workspace_context" not in json.dumps(provider_requests()[1])
    assert note not in json.dumps(provider_requests()[1])
    session.command("import", "-window", "root", str(args.output / "after-reply.png"))
    report.update(passed=True, saved_status=saved, preview=preview, packet=packet,
                  workspace_evidence=evidence, start=starts[0], provider_requests=2,
                  preview_provider_requests=0, material_provider_requests=1,
                  ordinary_followup_omits_materials=True, actual_native_dom_input=True,
                  full_budget=args.full_budget,
                  visible_packet_bytes=sum(len(packet[field].encode()) for field in ("goal", "completed", "remaining", "constraints"))
                      + sum(len(material["label"].encode()) + len(material["text"].encode()) for material in packet["materials"]))
except BaseException as error:
    report["error"] = repr(error)
    if "driver" in globals():
        try:
            report["last_eva_status"] = shown_text("#eva-status")
            report["last_workspace_status"] = shown_text("#eva-workspace-status")
            report["last_native_status"] = shown_text("#native-status")
            session.command("import", "-window", "root", str(args.output / "failure.png"))
        except Exception:
            pass
    raise
finally:
    session.close()
    (args.output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"passed": report["passed"], "report": str(args.output / "report.json")}), flush=True)
