#!/usr/bin/env python3
"""Real Aether/jsh failed-command review and explicit Send to a fixture Provider."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import shlex
import subprocess
import sys
from types import SimpleNamespace

from eva_fixture import allow_long_fixture_context, prepare_eva_fixture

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
p.add_argument("--selected-old-failure", action="store_true",
               help="Review an older real jsh failure through its native card after a newer failure in the same Mission")
p.add_argument("--archived-after-close", action="store_true",
               help="Close the source PTY and review its exact durable execution generation from a fresh Mission-bound jsh pane")
a = p.parse_args()
if a.archived_after_close and a.selected_old_failure:
    p.error("choose either --archived-after-close or --selected-old-failure")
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
def exercise_selected_old_failure(ui, request_log):
    driver = session.aether_driver
    repository = session.root / "selected-failure-repository"
    repository.mkdir(mode=0o700)
    session.command("git", "init", "--quiet", str(repository))
    session.command("git", "-C", str(repository), "-c", "user.name=Fixture",
                    "-c", "user.email=fixture@example.invalid", "commit", "--quiet",
                    "--allow-empty", "-m", "fixture")

    def text(selector):
        return driver.execute("return document.querySelector(arguments[0]).textContent", [selector])

    def section(selector):
        if not driver.execute("return document.querySelector(arguments[0]).open", [selector]):
            driver.click(selector + " > summary")

    def provider_requests():
        return [json.loads(line) for line in request_log.read_text().splitlines()] if request_log.exists() else []

    # Save a genuine, unsent Workspace task and Mission; these operations do
    # not start a provider task or authorize sharing terminal material.
    section("#agent-workspace")
    section("#workspace-native")
    wait("native composer", lambda: driver.execute("return !document.querySelector('#native-repository').disabled"))
    driver.type("#native-repository", str(repository))
    driver.type("#native-title", "Selected old failure source")
    driver.type("#native-goal", "Review one exact historical shell failure without starting this task")
    driver.click("#native-save-draft")
    wait("saved source task", lambda: "Task draft saved" in text("#native-status"))
    section("#workspace-mission")
    wait("eligible source Mission", lambda: driver.execute("return !document.querySelector('#mission-new').disabled"))
    driver.type("#mission-title", "Selected failure GUI fixture")
    driver.type("#mission-goal", "Review the selected older diagnostic, not the newest failure")
    driver.type("#mission-repository", "fixture/selected-failure")
    driver.click("#mission-new")
    wait("saved source Mission", lambda: text("#mission-selected-title") == "Selected failure GUI fixture")
    # The saved task owns a managed worktree. Read the actual selected Mission
    # and its linked native task rather than guessing that the seed repo is
    # still the Mission's authorized terminal directory.
    from native_eva_attention import workspace_call
    workspace_state = session.root / "workspace-state"
    selected_mission_id = driver.execute("return document.querySelector('#mission-select').value")
    missions = workspace_call(workspace_state, "MissionList")["Missions"]["missions"]
    matching = [mission for mission in missions if mission["title"] == "Selected failure GUI fixture"]
    assert len(matching) == 1 and matching[0]["id"] == selected_mission_id
    mission = workspace_call(workspace_state, {"ReadMission": {"id": selected_mission_id}})["Mission"]["mission"]
    assert mission["id"] == selected_mission_id and mission["revision"] == matching[0]["revision"]
    assert len(mission["repositories"]) == 1
    assigned = mission["repositories"][0]
    assert assigned["identity"]["full_name"] == "fixture/selected-failure"
    assert len(assigned["tasks"]) == 1
    linked = assigned["tasks"][0]
    native = workspace_call(workspace_state, {"InspectNative": {"id": linked["conversation"]}})["Native"]["snapshot"]
    assert native["id"] == linked["conversation"] and native["task"]["id"] == linked["task_id"]
    assert native["task"]["title"] == "Selected old failure source" and native["task"]["status"] == "created"
    seed_repository = repository.resolve(strict=True)
    repository = Path(assigned["path"]).resolve(strict=True)
    assert repository.is_dir() and repository.is_relative_to(session.root.resolve(strict=True))
    assert repository == Path(native["task"]["worktree_path"]).resolve(strict=True)
    assert seed_repository == Path(native["task"]["repo_root"]).resolve(strict=True)
    assert repository != seed_repository
    mission_source = dict(mission_id=mission["id"], mission_revision=mission["revision"],
                          repository=assigned, linked_task=linked, seed_repository=str(seed_repository),
                          verified_worktree=str(repository), native_task_id=native["task"]["id"])
    (a.output / "selected-mission-source.json").write_text(json.dumps(mission_source, indent=2) + "\n")
    ui.open_work_card()
    section("#eva-details")
    driver.click("#eva-project-list")
    wait("exact project choice", lambda: driver.execute("return document.querySelector('#eva-project-choices').options.length === 2"))
    driver.type("#eva-project-choices", "\ue010")
    driver.click("#eva-project-bind")
    wait("Mission bound to Eva", lambda: "Project · Selected failure GUI fixture" in text("#eva-sources"))
    driver.click("#eva-close")
    driver.click("#terminal-tab")
    assert not provider_requests(), "Mission setup called the Provider"

    journal = Path(session.env["XDG_STATE_HOME"]) / "jsh/executions.jsonl"
    old_marker = "EVA_SELECTED_OLDER_AUTHENTIC_DIAGNOSTIC"
    old_tail = "EVA_ARCHIVED_FINAL_ERROR"
    new_marker = "EVA_NEWER_UNRELATED_DIAGNOSTIC"
    secret = "fixture-selected-old-sensitive-token-123456"

    # Establish the real physical shell cwd separately so the historical build
    # is journaled as the actual ./cargo check command, not a compound wrapper.
    change_directory = "cd " + shlex.quote(str(repository))
    driver.type("#ime-input", change_directory + "\ue007")
    def cwd_ready():
        if not journal.exists():
            return False
        rows = [json.loads(line) for line in journal.read_text().splitlines()]
        starts = [row for row in rows if row.get("event") == "start" and row.get("command") == change_directory]
        return len(starts) == 1 and any(row.get("event") == "finish" and row.get("id") == starts[0]["id"]
            and row.get("exit_code") == 0 and row.get("cwd_after") == str(repository) for row in rows)
    wait("verified jsh project cwd", cwd_ready)

    def failure(name, marker, code, *, redact=False, build=False):
        script = repository / "cargo" if build else session.root / "bin" / name
        receipt = ui.directory / (name + ".json")
        program = ["#!/usr/bin/python3", "import json, os", "from pathlib import Path",
                   "parent = os.getppid()",
                   "Path(" + repr(str(receipt)) + ").write_text(json.dumps(dict(pid=os.getpid(),parent=parent,parent_executable=os.readlink(f'/proc/{parent}/exe'),pgid=os.getpgrp(),foreground_pgid=os.tcgetpgrp(0),tty=os.ttyname(0),cwd=os.getcwd(),session_id=os.environ.get('JSH_SESSION_ID'))))",
                   "print(" + repr(marker) + ", flush=True)"]
        if redact:
            program.append("print(" + repr("Authorization: Bearer " + secret) + ", flush=True)")
            if a.archived_after_close:
                program.extend([
                    "for line in range(160): print('diagnostic %03d ' % line + 'x' * 50)",
                    "print(" + repr(old_tail) + ", flush=True)",
                ])
        program.append("raise SystemExit(" + str(code) + ")")
        script.write_text("\n".join(program) + "\n")
        script.chmod(0o700)
        command = "./cargo check" if build else shlex.quote(str(script))
        driver.type("#ime-input", command + "\ue007")
        wait("foreground failure receipt", lambda: receipt.is_file() and receipt.stat().st_size)
        native = json.loads(receipt.read_text())
        assert native["pgid"] == native["foreground_pgid"] and native["tty"].startswith("/dev/pts/")
        assert native["cwd"] == str(repository)
        assert Path(native["parent_executable"]).samefile(session.binaries["jsh"])

        def finished():
            if not journal.exists():
                return None
            rows = [json.loads(line) for line in journal.read_text().splitlines()]
            starts = [row for row in rows if row.get("event") == "start" and row.get("command") == command]
            if len(starts) != 1:
                return None
            ends = [row for row in rows if row.get("event") == "finish" and row.get("id") == starts[0]["id"]]
            return (starts[0], ends[0]) if len(ends) == 1 else None

        start, end = wait("actual jsh journal completion", finished)
        assert end["exit_code"] == code and end["cwd_after"] == str(repository)
        wait("source process reaped", lambda: not Path(f"/proc/{native['pid']}").exists())
        return dict(start=start, finish=end, foreground=native)

    def recorded_output(source):
        raw = journal.read_text()
        if not raw.endswith("\n"):
            return None
        rows = [json.loads(line) for line in raw.splitlines()]
        starts = [row for row in rows if row.get("event") == "start" and row.get("id") == source["start"]["id"]]
        if len(starts) != 1:
            return None
        assert all(starts[0].get(key) == source["start"].get(key)
                   for key in ("session_id", "id", "seq", "started_at_ms"))
        outputs = [row for row in rows if row.get("event") == "output" and row.get("id") == starts[0]["id"]]
        return outputs[0] if len(outputs) == 1 else None

    def search_build():
        search_env = dict(session.env, JSH_EXECUTION_JOURNAL_PATH=str(journal))
        before_search = hashlib.sha256(journal.read_bytes()).hexdigest()
        searched = subprocess.run([str(session.binaries["jsh"]), "context", "search", "最近一次构建失败", "-n", "1", "--json"],
                                  cwd=repository, env=search_env, capture_output=True, text=True, check=True, timeout=10)
        result = json.loads(searched.stdout)
        assert result["ok"] is True and result["kind"] == "search"
        assert len(result["executions"]) == 1
        assert result["executions"][0]["id"] == old["start"]["id"] and result["executions"][0]["exit_code"] == 17
        assert hashlib.sha256(journal.read_bytes()).hexdigest() == before_search
        return result

    old = failure("eva-selected-old-failure", old_marker, 17, redact=True, build=True)
    archived_source = None
    if a.archived_after_close:
        original_output = wait("original generation durable Output", lambda: recorded_output(old))
        assert old_marker in original_output["text"] and old_tail in original_output["text"]
        assert old["start"].get("session_id") and old["foreground"]["session_id"] == old["start"]["session_id"]
        initial_search = search_build()
        review_ref = initial_search["executions"][0]["review_ref"]
        expected_ref = "jsh-exec-v1/{session_id}/{id}/{seq}/{started_at_ms}".format(**old["start"])
        assert review_ref == expected_ref
        def birth(pid):
            try:
                return Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()[19]
            except (FileNotFoundError, ProcessLookupError):
                return None
        source_identity = (old["foreground"]["parent"], birth(old["foreground"]["parent"]))
        assert source_identity[1]
        driver.close_terminal()
        wait("original source Jsh reaped", lambda: birth(source_identity[0]) != source_identity[1])
        wait("new integrated shell control", lambda: driver.execute(
            "const b=document.querySelector('#open-integrated');return b&&!b.disabled&&b.getClientRects().length>0"))
        driver.click("#open-integrated")
        wait("fresh writable Jsh pane", lambda: driver.execute(
            "return !document.querySelector('#input').disabled && document.querySelector('#status').textContent.includes('jsh')"))
        ids_before = {row["id"] for row in [json.loads(line) for line in journal.read_text().splitlines()] if row.get("event") == "start"}
        driver.type("#input", change_directory)
        wait("exact directory command in the new pane", lambda: driver.execute(
            "return document.querySelector('#input').value === arguments[0] && !document.querySelector('#send').disabled",
            [change_directory]))
        driver.type("#send", "\ue007")
        def new_cwd_ready():
            rows = [json.loads(line) for line in journal.read_text().splitlines()]
            starts = [row for row in rows if row.get("event") == "start" and row.get("id") not in ids_before and row.get("command") == change_directory]
            return any(end.get("event") == "finish" and end.get("id") == start["id"] and end.get("exit_code") == 0 and end.get("cwd_after") == str(repository)
                       for start in starts for end in rows)
        wait("new Jsh verified physical worktree", new_cwd_ready)
        ui.open_work_card()
        section("#eva-details")
        if "Project · Selected failure GUI fixture" not in text("#eva-sources"):
            driver.click("#eva-project-list")
            wait("same saved Mission available", lambda: driver.execute("return document.querySelector('#eva-project-choices').options.length === 2"))
            driver.type("#eva-project-choices", "\ue010")
            driver.click("#eva-project-bind")
            wait("same Mission rebound", lambda: "Project · Selected failure GUI fixture" in text("#eva-sources"))
        driver.click("#eva-close")
        archived_source = dict(review_ref=review_ref, original_parent=source_identity[0], original_birth=source_identity[1],
                               original_session=old["start"]["session_id"], source_reaped=True,
                               output_sha256=hashlib.sha256(original_output["text"].encode()).hexdigest())

    newer = failure("eva-selected-newer-failure", new_marker, 23)
    assert old["start"]["id"] != newer["start"]["id"]
    assert old["finish"]["ended_at_ms"] <= newer["start"]["started_at_ms"]
    if a.archived_after_close:
        wait("newer unrelated durable Output", lambda: recorded_output(newer))
        assert newer["start"]["session_id"] != old["start"]["session_id"]
        assert newer["foreground"]["session_id"] == newer["start"]["session_id"]
        current_identity = (newer["foreground"]["parent"], birth(newer["foreground"]["parent"]))
        assert current_identity != source_identity and current_identity[1]
        assert birth(source_identity[0]) != source_identity[1]
        assert recorded_output(old) == original_output
        archived_source.update(new_parent=current_identity[0], new_birth=current_identity[1],
                               new_session=newer["start"]["session_id"], distinct_shell_sessions=True)
    else:
        assert old["start"]["seq"] < newer["start"]["seq"]
        assert old["foreground"]["parent"] == newer["foreground"]["parent"]
        assert old["foreground"]["tty"] == newer["foreground"]["tty"]
    assert not provider_requests(), "Shell failures called the Provider"
    shutil.copyfile(journal, a.output / "jsh-executions.jsonl")
    search_result = search_build()
    selected_search = search_result["executions"][0]
    old_id, newer_id = old["start"]["id"], newer["start"]["id"]
    if a.archived_after_close:
        assert selected_search["review_ref"] == review_ref
    (a.output / "context-search.json").write_text(json.dumps(search_result, indent=2, ensure_ascii=False) + "\n")
    assert not provider_requests(), "Execution search called the Provider"

    ui.open_work_card()
    wait("execution ID review control available", lambda: not driver.execute("return document.querySelector('#eva-failed-execution-id').disabled"))
    if a.archived_after_close:
        for target, error_text in [(selected_search["id"], "no longer retained"),
                                   (review_ref.rsplit("/", 1)[0] + "/" + str(old["start"]["started_at_ms"] + 1), "matching that review reference")]:
            driver.clear("#eva-failed-execution-id")
            driver.type("#eva-failed-execution-id", target)
            wait("negative source review enabled", lambda: not driver.execute("return document.querySelector('#eva-review-failed-execution').disabled"))
            driver.click("#eva-review-failed-execution")
            wait("unavailable exact source refused", lambda: error_text in text("#eva-status"))
            assert driver.execute("return document.querySelector('#eva-workspace-context').hidden")
            assert not provider_requests(), "Rejected source lookup called the Provider"
        # Rebinding after the latest shell command leaves a Mission project
        # with no current Eva task. It is still an eligible archive reader.
        section("#eva-details")
        driver.click("#eva-project-clear")
        wait("Mission cleared", lambda: "Project ·" not in text("#eva-sources"))
        driver.click("#eva-project-list")
        wait("same Mission can be rebound", lambda: driver.execute(
            "return document.querySelector('#eva-project-choices').options.length === 2"))
        driver.type("#eva-project-choices", "\ue010")
        driver.click("#eva-project-bind")
        wait("same Mission bound without an active task", lambda: (
            "Project · Selected failure GUI fixture" in text("#eva-sources")
            and driver.execute("return document.querySelector('#eva-memory-source-task-label').hidden")
        ))
        driver.clear("#eva-failed-execution-id")
    driver.type("#eva-failed-execution-id", review_ref if a.archived_after_close else selected_search["id"])
    wait("searched execution review enabled", lambda: not driver.execute("return document.querySelector('#eva-review-failed-execution').disabled"))
    driver.click("#eva-review-failed-execution")
    wait("searched old execution Workspace preview", lambda: driver.execute(
        "return !document.querySelector('#eva-workspace-context').hidden && document.querySelector('#eva-workspace-body').textContent.includes(arguments[0])", [old_marker]))
    searched_preview = text("#eva-workspace-body")
    assert old["start"]["id"] in searched_preview
    assert new_marker not in searched_preview and newer["start"]["id"] not in searched_preview and secret not in searched_preview
    assert not provider_requests(), "Reviewing the searched execution called the Provider"
    (a.output / "execution-id-preview.txt").write_text(searched_preview)
    if a.archived_after_close:
        preview = searched_preview
        selected = latest = None
        assert old["start"]["id"] in preview and "Log" in preview and "Source ·" in preview
        assert old_tail in preview and "[review excerpt truncated]" in preview
        (a.output / "archived-source.json").write_text(json.dumps(archived_source, indent=2) + "\n")
    else:
        driver.click("#eva-workspace-cancel")
        wait("execution ID review cancelled", lambda: driver.execute("return document.querySelector('#eva-workspace-context').hidden"))
        assert not provider_requests(), "Cancelling the execution review called the Provider"
        driver.execute("document.querySelector('#eva-close').scrollIntoView({block:'center'})")
        driver.type("#eva-close", "\ue007")
        wait("Eva closed before command-card review", lambda: driver.execute("return document.querySelector('#eva-card').hidden"))

        if driver.execute("return document.querySelector('#command-block-panel').hidden"):
            driver.click("#command-block-toggle")
        wait("command history refresh enabled", lambda: not driver.execute("return document.querySelector('#command-block-refresh').disabled"))
        driver.click("#command-block-refresh")

        def card_for(execution_id):
            return driver.execute("""
                const card=Array.from(document.querySelectorAll('#command-block-list details.command-block'))
                  .find(card=>card.querySelector('.command-block-meta')?.textContent === 'PTY-reported OSC 133 · '+arguments[0]);
                return card ? {sequence:card.dataset.sequence,revision:card.dataset.revision,open:card.open} : null;
            """, [execution_id])

        selected = wait("older authentic command card", lambda: card_for(old_id))
        latest = wait("newer authentic command card", lambda: card_for(newer_id))
        assert selected["sequence"] != latest["sequence"]
        card = '#command-block-list details.command-block[data-sequence=' + json.dumps(selected["sequence"]) + '][data-revision=' + json.dumps(selected["revision"]) + ']'
        if not selected["open"]:
            driver.click(card + " > summary")
        button = card + " .command-block-eva-failure"
        wait("older failure review available", lambda: driver.execute("const b=document.querySelector(arguments[0]);return !!b&&!b.disabled", [button]))
        driver.click(button)
        wait("selected old failure Workspace preview", lambda: driver.execute(
            "return !document.querySelector('#eva-workspace-context').hidden && document.querySelector('#eva-workspace-body').textContent.includes(arguments[0])", [old_marker]))
        preview = text("#eva-workspace-body")
        assert new_marker not in preview and newer_id not in preview and secret not in preview
        assert old_id in preview and "Log" in preview and "Source ·" in preview
        assert preview == searched_preview, "The two explicit routes reviewed different source material"
        assert not provider_requests(), "Opening the old failure preview called the Provider"
    (a.output / "preview.txt").write_text(preview)
    driver.clear("#eva-workspace-question")
    driver.type("#eva-workspace-question", "Explain why this selected older command failed.")
    wait("reviewed Workspace Send enabled", lambda: not driver.execute("return document.querySelector('#eva-workspace-send').disabled"))
    assert not provider_requests(), "Editing the review question called the Provider"
    session.command("import", "-window", "root", str(a.output / "before-send.png"))
    driver.click("#eva-workspace-send")
    wait("one explicitly requested Provider call", lambda: len(provider_requests()) == 1)
    wait("visible selected-failure reply", lambda: "Native keys received." in text("#eva-replies"))
    [request] = provider_requests()
    blocks = []
    for item in request["input"]:
        for content in item.get("content", []):
            try:
                value = json.loads(content.get("text", ""))
            except (ValueError, TypeError):
                continue
            if "untrusted_workspace_context" in value:
                blocks.append(value["untrusted_workspace_context"])
    assert len(blocks) == 1
    packet = blocks[0]["packet"]
    assert packet["project_id"] == mission["id"]
    conversation_line = next(line for line in preview.splitlines() if line.startswith("Conversation · "))
    reviewed_conversation, separator, revision = conversation_line.removeprefix("Conversation · ").rpartition(" · revision ")
    assert reviewed_conversation and separator and revision.isdigit()
    assert packet["conversation"] == reviewed_conversation
    assert len(packet["materials"]) == 1
    material = packet["materials"][0]
    assert material["kind"] == "Log" and old_marker in material["text"]
    if a.archived_after_close:
        assert material["truncated"] and material["text"].rstrip().endswith(old_tail)
        assert len(material["text"].encode()) <= 8192
    assert new_marker not in material["text"] and secret not in material["text"]
    assert material["source"]["conversation"] == reviewed_conversation
    assert material["source"]["event_id"] == old_id
    assert material["source"]["revision"] and material["source"]["revision"] in preview
    encoded = json.dumps(request)
    assert new_marker not in encoded and secret not in encoded
    assert len(provider_requests()) == 1
    (a.output / "provider-request.json").write_text(json.dumps(request, indent=2) + "\n")
    session.command("import", "-window", "root", str(a.output / "after-send.png"))
    report.update(passed=True, selected_old_failure=a.selected_old_failure, archived_after_close=a.archived_after_close,
                  archived_source=archived_source, older_execution=old,
                  newer_execution=newer, selected_native_card=selected,
                  newer_native_card=latest, verified_project_id=packet["project_id"],
                  verified_mission_source=mission_source,
                  material_source=material["source"], provider_requests=1,
                  explicit_workspace_send=True, zero_provider_before_send=True,
                  old_diagnostic_only=True, old_secret_redacted=True,
                  context_search=search_result, search_journal_unchanged=True,
                  execution_id_review_cancelled=a.selected_old_failure,
                  both_explicit_routes_same_preview=a.selected_old_failure,
                  stale_archive_sources_rejected=a.archived_after_close,
                  archived_tail_visible_in_taskless_mission=a.archived_after_close,
                  shell_failure_executions=2,
                  preview_sha256=hashlib.sha256(preview.encode()).hexdigest())


report = dict(passed=False, scope=__doc__, binaries=session.binary_hashes)
try:
    configure_session(session, "aether")
    request_log = configure_provider(session)
    if a.archived_after_close:
        allow_long_fixture_context(session, request_log)
    session.start_display()
    session.daemon = session.launch(
        "daemon", [str(session.binaries["jcompaniond"]), str(request_log.parent)]
    )
    wait("coordinator socket", (session.root / "eva.sock").is_socket)
    prepare_eva_fixture(session, wait)
    session.launch_host(0, instance="original")
    ui = AetherCreationUI(session, "aether", instance="original")
    if a.selected_old_failure or a.archived_after_close:
        exercise_selected_old_failure(ui, request_log)
    else:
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
    if (a.selected_old_failure or a.archived_after_close) and session.aether_driver is not None:
        try:
            report["review_diagnostic"] = session.aether_driver.execute("""
                const state=id=>{
                    const node=document.getElementById(id);
                    return node && {text:node.textContent, value:node.value,
                        disabled:node.disabled, hidden:node.hidden, visible:node.getClientRects().length>0};
                };
                return Object.fromEntries(['eva-status','eva-sources','eva-project-status',
                    'eva-failed-execution-id','eva-review-failed-execution',
                    'eva-workspace-context','eva-workspace-status',
                    'eva-workspace-body','eva-workspace-send'].map(id=>[id,state(id)]));
            """)
        except Exception as diagnostic_error:
            report["review_diagnostic_error"] = repr(diagnostic_error)
    raise
finally:
    if "ui" in globals():
        shutil.copytree(ui.directory, a.output / "native-ui")
    session.close()
    (a.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
