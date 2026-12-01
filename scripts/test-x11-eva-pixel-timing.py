#!/usr/bin/env python3
"""Observe Aether WebKit cancellation and durable Workspace badges in native X11 pixels."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import hashlib
import json
import os
from pathlib import Path
import runpy
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import time
import uuid


CANCEL_STATUS = "#eva-replies article[data-turn] > strong:nth-of-type(2)"
WAITING = "Waiting for a reply…"
SCENARIOS = {
    "cancel": "cancel_local_feedback_p95_at_most_100ms",
    "fact-idle": "fact_visible_idle_p95_at_most_150ms",
    "fact-compile": "fact_visible_compile_output_p95_at_most_150ms",
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def process_identity(pid, binary):
    proc = Path("/proc") / str(pid)
    assert (proc / "exe").samefile(binary)
    start = int((proc / "stat").read_text().rpartition(") ")[2].split()[19])
    assert start > 0
    return dict(pid=pid, start_ticks=start, executable_sha256=digest(proc / "exe"))


def css(driver, selector):
    return driver.execute("""
        const element = document.querySelector(arguments[0]);
        if (!element || !element.getClientRects().length) return null;
        const box = element.getBoundingClientRect();
        if (box.x < 0 || box.y < 0 || box.right > innerWidth || box.bottom > innerHeight) return null;
        const hit = document.elementFromPoint(box.x + Math.min(24, box.width / 2), box.y + box.height / 2);
        if (!hit || !element.contains(hit)) return null;
        return [Math.floor(box.x), Math.floor(box.y), Math.ceil(box.width), Math.ceil(box.height)];
    """, [selector])


def text_box(driver, selector):
    return driver.execute("""
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(arguments[0]));
        const box = range.getBoundingClientRect();
        return [Math.floor(box.x), Math.floor(box.y), Math.ceil(box.width), Math.ceil(box.height)];
    """, [selector])


def point(witness, window, area):
    x, y, width, height = area
    return witness.root_point(window, x + width // 2, y + height // 2)


def label_region(witness, window, boxes):
    from x11_region_witness import Region

    x = min(row[0] for row in boxes)
    y = min(row[1] for row in boxes)
    width = min(128, max(row[0] + row[2] for row in boxes) - x)
    height = max(row[1] + row[3] for row in boxes) - y
    return Region(*witness.root_point(window, x, y), width, height)


def write_reference(region, output, baseline, target):
    return {
        role: dict(screenshot=f"{role}.png", sha256=region.save(pixels, output / f"{role}.png"))
        for role, pixels in (("baseline", baseline), ("target", target))
    }


def settled_difference(witness, region, baseline):
    current = witness.stable_pixels(region)
    changed = sum(baseline[i:i+3] != current[i:i+3] for i in range(0, len(baseline), 3))
    return current if changed >= 24 else None


def painted_text(witness, region):
    pixels = witness.stable_pixels(region)
    glyph_pixels = sum(min(pixels[i:i+3]) >= 128 for i in range(0, len(pixels), 3))
    return pixels if glyph_pixels >= 24 else None


def save_sample(region, output, measured, actual, baseline, event_id, window, window_before, window_after):
    assert window_before and window_after, "the physical witness lost the exact application focus"
    sample = dict(measured, event_id=event_id, focus_before=window, focus_after=window)
    for slot, pixels in (("screenshot", actual), ("closed_screenshot", baseline)):
        image = f"{event_id}{'-before' if slot == 'closed_screenshot' else ''}.png"
        sample[slot] = image
        sample["sha256" if slot == "screenshot" else "closed_sha256"] = region.save(pixels, output / image)
    with (output / "pixel-samples.jsonl").open("a") as stream:
        stream.write(json.dumps(sample) + "\n")
    return sample


def prepare_cancel(profile, env, samples):
    from cognition_contracts import decision, envelope

    provider = profile / "provider.json"
    provider.write_text(json.dumps(dict(
        enabled=True, provider="openai_responses", endpoint="https://api.openai.com/v1/responses",
        model="gpt-6.1-sol", structured_outputs=True, max_output_tokens=1024, timeout_ms=6500,
        max_requests_per_session=samples + 1, decision="v2", reasoning_effort="low", daily_budget_usd=1,
        proactivity="quiet", credential={"source": "env"},
    )))
    provider.chmod(0o600)
    response = envelope(decision(
        mode="reply", utterance="The deliberately delayed synthetic response.",
        gesture=None, attention_ref=None, evidence_refs=[], proposal=None,
        explanation="Private synthetic cancellation fixture.",
    ))
    fixtures = [dict(status=200, delay_ms=4500, body=response)] * (samples + 1)
    (profile / "provider-fixture-responses.json").write_text(json.dumps(fixtures))
    # Fixture transport needs no credential. A production build cannot send
    # these requests because the private environment contains no key.
    env["EVA_COMPANION_FIXTURE_TRANSPORT"] = "1"


def workspace_call(endpoint, expected, action, fields):
    with socket.socket(socket.AF_UNIX) as peer:
        peer.settimeout(12)
        peer.connect(str(endpoint))
        pid, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        assert pid == expected and uid == os.getuid() == endpoint.stat().st_uid
        request = {"Command": {"version": 2, "command": {action: fields}}}
        peer.sendall(json.dumps(request).encode() + b"\n")
        with peer.makefile("rb") as stream:
            reply = json.loads(stream.readline(4 * 1024 * 1024))["Reply"]
        if "Ok" not in reply:
            raise RuntimeError(f"Private Workspace refused {action}: {reply}")
        return reply["Ok"]


def prepare_worktree(root, env):
    repo = root / "fact-test-repo"
    tree = root / "managed" / "fact-worktree"
    repo.mkdir(mode=0o700)
    tree.parent.mkdir(mode=0o700)

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], env=env, text=True, timeout=15).strip()

    git("init", "-q")
    (repo / "fixture.txt").write_text("Local task badge measurement fixture.\n")
    git("add", "fixture.txt")
    git("-c", "user.name=Eva Fixture", "-c", "user.email=eva-fixture@example.invalid",
        "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Fixture")
    base = git("rev-parse", "HEAD")
    git("worktree", "add", "-q", "-b", "aether-fact-fixture", str(tree), base)
    tree.chmod(0o700)
    profile = root / "fact-profile.toml"
    profile.write_text("# private only\n")
    profile.chmod(0o600)
    return repo, tree, base, profile


def draft_inputs(project, index):
    repo, tree, base, profile = project
    now = time.time_ns() // 1_000_000
    identifier = str(uuid.uuid4())
    task = dict(id=identifier, title=f"Local pending draft {index}", provider="claude", status="created",
                repo_root=str(repo), worktree_path=str(tree), branch="aether-fact-fixture", base_commit=base,
                source=None, source_context=None, brief=dict(goal="Review this private saved task", validation=None),
                created_at_ms=now, updated_at_ms=now)
    return identifier, dict(draft=dict(namespace="aether:workspace-native", source_profile=str(profile), task=task))


def archive_draft(call, snapshot):
    attached = call("AttachNative", dict(id=snapshot["id"], incarnation=snapshot["incarnation"],
                                         view="private-fact-calibration"))["Native"]
    control = attached["control"]
    try:
        response = call("ControlNative", dict(
            control=control, operation=str(uuid.uuid4()), action={"MutateTask": {
                "expected_sequence": attached["snapshot"]["sequence"], "mutation": "Archive",
            }},
        ))["Native"]
        assert response["snapshot"]["task"]["status"] == "archived"
    finally:
        call("DetachNative", dict(control=control))


def compile_terminal_load(directory):
    """Keep actual compiler diagnostics flowing through the benchmarked PTY."""
    compiler = shutil.which("cc")
    if not compiler or not os.isatty(1):
        raise RuntimeError("Compiler output requires cc and the exact terminal PTY")
    with (directory / "diagnostics.c").open("w") as source:
        source.write("#warning private Eva compiler-output fixture\n" * 24)
    started, lines = None, 0
    deadline = time.monotonic() + 60
    while not (directory / "stop").exists() and time.monotonic() < deadline:
        result = subprocess.run([compiler, "-fsyntax-only", "-fdiagnostics-color=never",
                                 str(directory / "diagnostics.c")], capture_output=True, check=True, timeout=4)
        diagnostics = result.stderr.splitlines()
        if not diagnostics:
            raise RuntimeError("The compiler did not emit diagnostics")
        if started is None:
            started = time.monotonic_ns()
        sys.stdout.buffer.write(result.stderr)
        sys.stdout.buffer.flush()
        lines += len(diagnostics)
        next_state = directory / "load.next"
        next_state.write_text(json.dumps(dict(kind="compile_output", started_ns=started,
                                              ended_ns=time.monotonic_ns(), output_lines=lines)))
        next_state.replace(directory / "load.json")
        time.sleep(.12)


def measure_cancel(args, driver, wait, witness, window, body):
    output = args.output
    profile = output / "profile"
    request_log = profile / "provider-fixture-requests.jsonl"
    index_path = profile / "dialogue-index.json"
    pending_log = output / "pending-turns.jsonl"
    driver.click("#eva-open")
    wait(lambda: css(driver, "#eva-message"), "the actual WebKit composer did not open")

    def row_status():
        return driver.execute("""
            const rows = document.querySelectorAll('#eva-replies > article[data-turn]');
            if (rows.length !== 1) return null;
            const row = rows[0];
            return {turn: row.dataset.turn, prompt: row.querySelector('p').textContent,
                    status: row.querySelector('strong:nth-of-type(2)').textContent};
        """)

    def find_turn(identifier, final):
        if not index_path.is_file():
            return None
        matches = [row for row in json.loads(index_path.read_bytes())["turns"] if row["turn_id"] == identifier]
        if len(matches) != 1:
            return None
        row, = matches
        entry = row["entry"]
        assert entry["publisher"] == {"source_id": body["host_id"], "host_incarnation": body["incarnation"]}
        assert entry["route"] == "text_responses"
        if final:
            return row if entry["interrupted"] and entry["finished"] and entry["end"] == "interrupted" \
                and not entry["generated"] and not entry["displayed"] else None
        return row if entry["end"] is None and not any(entry[key] for key in (
            "generated", "displayed", "interrupted", "finished")) else None

    def request_line(index, prompt):
        if not request_log.is_file():
            return None
        lines = request_log.read_bytes().splitlines()
        if len(lines) <= index:
            return None
        assert len(lines) == index + 1, "unexpected provider fixture traffic"
        raw = lines[index]
        history = json.loads(raw)["input"]
        texts = [part.get("text") for row in history if row.get("role") == "user" and isinstance(row["content"], list)
                 for part in row["content"] if part.get("type") == "input_text"]
        assert texts.count(prompt) == 1, "the provider recorded a different turn"
        return raw

    def start(index):
        if index:
            # Reset the untimed fixture without scrolling Settings into view.
            driver.execute("document.querySelector('#eva-new').click(); return true")
            wait(lambda: driver.execute("return !document.querySelector('#eva-replies article')"),
                 "new conversation did not reset the measured reply position")
        prompt = f"Private cancel latency sample {index:02d}"

        def enter_exact_prompt():
            # Untimed fixture setup. The measured Stop reply always uses XTEST.
            return driver.execute("""
                const input = document.querySelector('#eva-message');
                if (input.value !== arguments[0]) {
                    input.value = arguments[0];
                    input.dispatchEvent(new Event('input', {bubbles: true}));
                }
                return !document.querySelector('#eva-send').disabled;
            """, [prompt])

        wait(enter_exact_prompt, "the private fixture prompt was not entered exactly")
        last_attempt = 0.0

        def setup_request():
            nonlocal last_attempt
            raw = request_line(index, prompt)
            if raw:
                return raw
            if time.monotonic() >= last_attempt + 2:
                sent = driver.execute("""
                    const input = document.querySelector('#eva-message');
                    const send = document.querySelector('#eva-send');
                    if (input.value !== arguments[0] || send.disabled ||
                        document.querySelector('#eva-replies article[data-turn]')) return false;
                    send.click();
                    return true;
                """, [prompt])
                if sent:
                    last_attempt = time.monotonic()
            return None

        try:
            raw = wait(setup_request, "the private provider did not observe this turn")
        except AssertionError:
            state = driver.execute("""
                return {status:document.querySelector('#eva-status').textContent,
                        disabled:document.querySelector('#eva-send').disabled};
            """)
            print(json.dumps(dict(cancel_setup_failed=index, state=state, row=row_status())), flush=True)
            raise
        def waiting_turn():
            row = row_status()
            return row if row and row["prompt"] == prompt and row["status"] == WAITING else None

        displayed = wait(waiting_turn, "the exact reply did not reach the pending provider status")
        driver.execute("document.querySelector(arguments[0]).scrollIntoView({block:'nearest'}); return true",
                       [CANCEL_STATUS])
        logical = wait(lambda: css(driver, CANCEL_STATUS), "the pending reply label was not visible")
        control = wait(lambda: css(driver, "#eva-cancel") if driver.execute(
            "return !document.querySelector('#eva-cancel').disabled") else None, "Stop reply was not enabled")
        witness.aim(*point(witness, window, control), window)
        pending = wait(lambda: find_turn(displayed["turn"], False), "the exact turn did not remain pending")
        seen = time.monotonic_ns()
        return displayed, pending, seen, raw, logical

    def stopped(identifier):
        row = row_status()
        return row and row["turn"] == identifier and row["status"] == "Reply stopped"

    first, _, _, _, label = start(0)
    region = label_region(witness, window, [label])
    time.sleep(.35)
    baseline = wait(lambda: painted_text(witness, region), "calibration pending glyphs never reached the X11 root")
    witness.click()
    wait(lambda: stopped(first["turn"]), "calibration Stop reply did not render")
    wait(lambda: find_turn(first["turn"], True), "calibration cancel was not durably interrupted")
    time.sleep(.35)
    target = wait(lambda: settled_difference(witness, region, baseline),
                  "cancel calibration never changed the visible status pixels")
    references = write_reference(region, output, baseline, target)
    samples = []
    for index in range(1, args.samples + 1):
        displayed, pending, seen, raw, logical = start(index)
        assert label_region(witness, window, [logical]) == region, "reply geometry changed since calibration"
        wait(lambda: witness.stable_pixels(region) == baseline,
             "the selected pending status did not physically repaint before the click")
        with pending_log.open("a") as stream:
            stream.write(json.dumps(dict(observed_ns=seen, row=pending)) + "\n")
        before = witness.focused(window)
        try:
            sample, observed, closed = witness.observe_from_current(region, {"target": target}, witness.click, timeout=3)
        except TimeoutError:
            region.save(witness.pixels(region), output / f"cancel-{index:02d}-timeout.png")
            print(json.dumps(dict(cancel_measurement_timeout=index, row=row_status(), focus=witness.focused(window),
                                  label=css(driver, CANCEL_STATUS), expected_region=asdict(region))), flush=True)
            raise
        after = witness.focused(window)
        displayed_turn = wait(lambda: row_status() if stopped(displayed["turn"]) else None,
                              "visible pixels did not belong to the exact cancelled WebKit turn")
        wait(lambda: find_turn(displayed["turn"], True), "the exact measured turn did not durably cancel")
        receipt_read_ns = time.monotonic_ns()
        sample["cancel"] = dict(
            turn_id=displayed["turn"], request_index=index, request_sha256=hashlib.sha256(raw).hexdigest(),
            pending_turn_id=pending["turn_id"], displayed_turn_id=displayed_turn["turn"],
            prompt_sha256=hashlib.sha256(displayed["prompt"].encode()).hexdigest(),
            pending_observed_ns=seen, receipt_read_ns=receipt_read_ns,
        )
        samples.append(save_sample(region, output, sample, observed, closed, f"cancel-{index:02d}",
                                   window, before, after))
    shutil.copy2(request_log, output / request_log.name)
    shutil.copy2(index_path, output / index_path.name)
    return dict(
        input_control="#eva-cancel", target_control=CANCEL_STATUS, target_visible_text="Reply stopped",
        pointer_source="XTEST", event_kind="cancel", workload={"kind": "idle"},
        region=asdict(region), references=references, native_samples=samples,
        cancel_fixture=dict(requests_sha256=digest(output / request_log.name), dialogue_index_sha256=digest(output / index_path.name),
                            pending_turns_sha256=digest(pending_log), calibration_requests=1,
                            host_id=body["host_id"], host_incarnation=body["incarnation"]),
    )


def measure_facts(args, driver, wait, witness, window, workspace, project):
    from native_eva_latency import saved_fact, workspace_commit

    output = args.output
    process, endpoint = workspace
    trace = output / "workspace.log"
    workload = {"kind": "idle"}
    stress = None

    def call(action, fields):
        return workspace_call(endpoint, process.pid, action, fields)

    def badge(text):
        return driver.execute("""
            return document.querySelector('#eva-card').hidden &&
                   document.querySelector('#eva-open').textContent === arguments[0];
        """, [text])

    wait(lambda: badge("Ask Eva"), "the empty closed WebKit badge was not visible")
    assert css(driver, "#eva-open")
    empty = text_box(driver, "#eva-open")
    baseline_region = label_region(witness, window, [empty])
    witness.aim(*witness.root_point(window, 28, 68), window)
    empty_pixels = witness.stable_pixels(baseline_region)
    _, fields = draft_inputs(project, "calibration")
    calibration = call("SaveNativeDraft", fields)["Native"]
    assert calibration["control"] is None
    wait(lambda: badge("Ask Eva (1)"), "the independent calibration draft did not change the closed badge")
    assert css(driver, "#eva-open")
    populated = text_box(driver, "#eva-open")
    region = label_region(witness, window, (empty, populated))
    wait(lambda: settled_difference(witness, baseline_region, empty_pixels),
         "calibration saved draft never changed the visible badge pixels")
    target = witness.stable_pixels(region)
    archive_draft(call, calibration["snapshot"])
    wait(lambda: badge("Ask Eva"), "archiving the calibration did not restore the closed badge")
    baseline = wait(lambda: settled_difference(witness, region, target),
                    "archiving the calibration did not repaint the closed badge")
    references = write_reference(region, output, baseline, target)
    samples = []
    if args.mode == "fact-compile":
        stress = output / "compiler-load"
        stress.mkdir()
        driver.execute("document.querySelector('#ime-input').focus(); return true")
        assert witness.focused(window)
        subprocess.run(["xdotool", "type", "--clearmodifiers", "--delay", "4", "--", "eva-native-compile-load"],
                       check=True, timeout=6)
        subprocess.run(["xdotool", "key", "--clearmodifiers", "Return"], check=True, timeout=6)
        wait(lambda: (stress / "load.json").is_file(), "real compiler diagnostics did not reach the terminal PTY")
    try:
        with ThreadPoolExecutor(max_workers=1) as executor:
            for index in range(1, args.samples + 1):
                identifier, command = draft_inputs(project, index)
                wait(lambda: badge("Ask Eva"), "stale draft state remained before the next measured save")
                wait(lambda: witness.stable_pixels(region) == baseline,
                     "the preceding badge had not physically cleared before the next save")
                before = witness.focused(window)
                submitted = None

                def save():
                    began = time.monotonic_ns()
                    reply = call("SaveNativeDraft", command)
                    return began, time.monotonic_ns(), reply

                def begin():
                    nonlocal submitted
                    submitted = executor.submit(save)

                try:
                    sample, observed, closed = witness.observe_from_current(region, {"target": target}, begin, timeout=4)
                except (TimeoutError, ValueError):
                    region.save(witness.pixels(region), output / f"fact-{index:02d}-timeout.png")
                    state = driver.execute("""
                        let entry = document.querySelector('#eva-open');
                        return {text:entry.textContent, hovered:entry.matches(':hover'),
                                focused:entry.matches(':focus'), cardClosed:document.querySelector('#eva-card').hidden};
                    """)
                    print(json.dumps(dict(fact_measurement_timeout=index, badge=state, region=asdict(region),
                                          control=css(driver, "#eva-open"))), flush=True)
                    raise
                after = witness.focused(window)
                begun, acknowledged, reply = submitted.result(timeout=12)
                fact = saved_fact(reply, identifier, acknowledged)
                commit = workspace_commit(trace, fact, begun)
                assert commit is not None, "the exact saved draft did not emit a native commit trace"
                fact["host_commit"] = commit
                pixel = sample["pixel_observed_ns"]
                assert sample["event_ns"] <= begun <= commit["after_ns"] <= pixel
                measured = pixel - commit["after_ns"]
                native = call("InspectNative", {"id": fact["workspace_id"]})["Native"]
                inspected = native["snapshot"]
                inspection = dict(task_id=inspected["task"]["id"], incarnation=inspected["incarnation"],
                                  sequence=inspected["sequence"], status=inspected["task"]["status"],
                                  saved_draft=inspected["saved_draft"], live=inspected["live"],
                                  control=native["control"])
                assert all(inspection[key] == fact[key] for key in inspection)
                wait(lambda: badge("Ask Eva (1)"), "physical badge pixels did not correspond to one durable native task")
                sample.update(event_ns=commit["after_ns"], workspace_request_started_ns=begun,
                              elapsed_upper_bound_ns=measured, fact_available_to_presented_ns=measured,
                              durable_to_presented_lower_bound_ns=measured,
                              durable_to_presented_upper_bound_ns=pixel-commit["before_ns"],
                              workspace_fact=fact, workspace_inspected=inspection)
                samples.append(save_sample(region, output, sample, observed, closed, f"fact-{index:02d}",
                                           window, before, after))
                archive_draft(call, inspected)
        if stress:
            through = max(max(sample["pixel_observed_ns"], sample["workspace_fact"]["acknowledged_ns"])
                          for sample in samples)

            def covered():
                row = json.loads((stress / "load.json").read_bytes())
                return row if row["ended_ns"] >= through else None

            workload = wait(covered, "compiler diagnostics stopped before the final badge")
    finally:
        if stress:
            (stress / "stop").touch()
    report = dict(
        input_control="Workspace::SaveNativeDraft", target_control="#eva-open", target_visible_text="Ask Eva (1)",
        pointer_source="workspace_socket", event_kind="local_fact", workload=workload,
        region=asdict(region), references=references, native_samples=samples,
        fact_clock="workspace_commit_return", workspace_commit_trace_sha256=digest(trace),
        workspace_peer=dict(pid=process.pid, uid=os.getuid(), socket_owner_uid=endpoint.stat().st_uid,
                            proof="SO_PEERCRED"),
    )
    if stress:
        assert workload["started_ns"] < samples[0]["workspace_request_started_ns"]
        final = stress / "load.json"
        saved = output / "compile-load.json"
        shutil.copy2(final, saved)
        assert json.loads(saved.read_bytes())["ended_ns"] >= workload["ended_ns"]
        workload = json.loads(saved.read_bytes())
        report.update(workload=workload, compile_trace_sha256=digest(saved))
    return report


class PixelTimingProbe:
    def __init__(self, args):
        self.args = args
        self.runtime_parent = args.runtime_parent.resolve(strict=True)
        self.processes = {}

    def prepare(self, root, env, runtime, profile, spawn, wait):
        root.chmod(0o700)
        for name in ("EVA_COMPANION_OPENAI_API_KEY", "OPENAI_API_KEY"):
            env.pop(name, None)
        if self.args.mode == "cancel":
            prepare_cancel(profile, env, self.args.samples)
            return
        state = runtime / "workspace"
        state.mkdir(mode=0o700)
        endpoint = state / "run" / "host.sock"
        if len(os.fsencode(endpoint)) >= 108:
            raise ValueError("Use a short private --runtime-parent for the Unix workspace socket")
        env["JTERM_WORKSPACE_STATE_DIR"] = str(state)
        self.project = prepare_worktree(runtime, env)
        binary = self.args.workspace_binary.resolve(strict=True)
        process = spawn("workspace", binary, "--jterm-session-host",
                        environment=dict(env, JTERM_WORKSPACE_NATIVE_TIMING="1"))
        wait(endpoint.is_socket, "the private exact Workspace process did not listen")
        self.workspace = process, endpoint
        self.processes["jterm-sessiond"] = process.pid, binary
        if self.args.mode == "fact-compile":
            compiler_load = shlex.join([sys.executable, "-B", str(Path(__file__).resolve()),
                                        "--compiler-load", str(root / "compiler-load")])
            launcher = root / "bin" / "eva-native-compile-load"
            launcher.write_text(f"#!/bin/sh\nexec {compiler_load}\n")
            launcher.chmod(0o700)

    def provider_started(self, process, env):
        self.processes["jcompaniond"] = process.pid, self.args.daemon
        env.pop("EVA_COMPANION_FIXTURE_TRANSPORT", None)

    def window_manager_started(self, process):
        self.processes["jwm"] = process.pid, self.args.jwm

    def measure(self, driver, fixtures, command, jwm_command, profile):
        from x11_region_witness import NativeWitness

        wait = fixtures["wait_for"]
        driver.click("#open-integrated")
        wait(lambda: driver.execute(fixtures["READ"])["writable"], "the real jsh PTY did not activate")
        jwm_command("toggle_floating")
        driver.command("POST", "/window/rect", {"width": 880, "height": 1020})
        wait(lambda: driver.execute("return Math.abs(innerWidth-880)<18 && devicePixelRatio===1"),
             "Aether did not settle at the selected native layout")

        def native_body():
            row = json.loads((profile / "residence.json").read_bytes())
            return row["possible_body"] if row["phase"] == "active" else None

        body = wait(native_body, "the native Aether body did not present")
        assert body["host_id"].startswith("aether-")
        window = int(command("xdotool", "getactivewindow"))
        pid = int(command("xdotool", "getwindowpid", str(window)))
        self.processes["aether"] = pid, self.args.binary
        before = {name: process_identity(*identity) for name, identity in self.processes.items()}
        protocols = ("_NET_WM_FRAME_DRAWN", "_NET_WM_FRAME_TIMINGS")
        advertised = command("xprop", "-root", "_NET_SUPPORTED")
        assert all(protocol in advertised for protocol in protocols)
        geometry = dict(row.split("=", 1) for row in command(
            "xdotool", "getwindowgeometry", "--shell", str(window)).splitlines())
        with NativeWitness() as witness:
            x, y = witness.root_point(window, 0, 0)
            assert witness.focused(window)
            if self.args.mode == "cancel":
                report = measure_cancel(self.args, driver, wait, witness, window, body)
            else:
                report = measure_facts(self.args, driver, wait, witness, window, self.workspace, self.project)
            report["x11_root"] = witness.root
        after = {name: process_identity(*identity) for name, identity in self.processes.items()}
        assert before == after, "an exact candidate process changed during measurement"
        report.update(
            result="observed", native_body_receipt=body, x11_window=window, x11_window_pid=pid,
            x11_window_process_start_ticks=before["aether"]["start_ticks"],
            live_instances={name: {"before": before[name], "after": after[name]} for name in before},
            window_geometry=dict(x=x, y=y, width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"])),
            background_native_protocols=protocols,
            environment={"device_pixel_ratio": 1, "visible_target": "private X11 composite root"},
        )
        return report


def run(args):
    sys.path.insert(0, str(args.companion_tests.resolve(strict=True)))
    args.output = args.output.resolve()
    programs = {"aether": args.binary, "jcompaniond": args.daemon, "jwm": args.jwm, "jsh": args.jsh}
    if args.workspace_binary:
        programs["jterm-sessiond"] = args.workspace_binary
    expected = {name: digest(path) for name, path in programs.items()}
    harness = Path(__file__).with_name("test-x11-companion.py")
    runpy.run_path(str(harness))["run"](args, pixel_timing=PixelTimingProbe(args))
    report = json.loads((args.output / "result.json").read_bytes())
    hashes = {"aether": report["binary_sha256"], "jcompaniond": report["daemon_sha256"],
              "jwm": report["jwm_sha256"], "jsh": report["jsh_sha256"]}
    if args.workspace_binary:
        hashes["jterm-sessiond"] = report["live_instances"]["jterm-sessiond"]["before"]["executable_sha256"]
    assert hashes == expected
    elapsed = sorted(sample["elapsed_upper_bound_ns"] for sample in report["native_samples"])
    p95 = elapsed[(95 * len(elapsed) + 99) // 100 - 1]
    case = "performance.aether." + SCENARIOS[args.mode]
    verdict = "passed" if p95 <= 1_000_000 * (100 if args.mode == "cancel" else 150) else "failed"
    report.update(schema="eva-candidate-probe/v1", scope="native_pixel_timing", witness="aether_webkit_v1",
                  baseline_mode="per_sample", clock="CLOCK_MONOTONIC", observation_semantics="visible_pixel_upper_bound",
                  binary_sha256=hashes, fixture_script_sha256=digest(harness), p95_upper_bound_ns=p95,
                  diagnostic=args.diagnostic, cases={} if args.diagnostic else {case: verdict},
                  result="observed" if args.diagnostic else verdict, archive=str(args.output))
    output = args.output / "cases.json"
    output.write_text(json.dumps(report, indent=2) + "\n")
    if not args.diagnostic:
        gate = runpy.run_path(str(args.gate.resolve(strict=True)))
        assert gate["proof_for"](case, report) == (verdict, hashes), "strict gate rejected the native report shape"
        assert gate["pixel_witness_matches"](args.output, report), "strict gate rejected exact physical pixels"
        assert gate["aether_webkit_sidecars_match"](args.output, report), "strict gate rejected native sidecars"
        if args.mode != "cancel":
            assert gate["workspace_trace_matches"](args.output / "workspace.log", report), "invalid Workspace trace"
    print(json.dumps(dict(report=str(output), result=report["result"], p95_upper_bound_ns=p95)))
    return 1 if report["result"] == "failed" else 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--compiler-load":
        compile_terminal_load(Path(sys.argv[2]).resolve(strict=True))
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=SCENARIOS, required=True)
    for name in ("binary", "daemon", "jwm", "jsh", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    family = Path(__file__).resolve().parents[2]
    parser.add_argument("--workspace-binary", type=Path)
    parser.add_argument("--gate", type=Path, default=family / "jterm_core/scripts/terminal-family-eva-candidate.py")
    parser.add_argument("--companion-tests", type=Path, default=family / "jcompanion/tests")
    parser.add_argument("--runtime-parent", type=Path, default=Path("/tmp"))
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--diagnostic", action="store_true")
    parser.set_defaults(work_card=False, work_card_layout=False, gtk_ime=False, proactivity=False,
                        work_card_handoff=False, work_card_handoff_verify=False, work_card_project=False,
                        work_card_code=False, work_card_pending_badge=False, gdk_scale=1,
                        without_frame_feedback=False, without_eva=False, peer_forge=None,
                        key_to_pixel=None, idle_sample=None)
    options = parser.parse_args()
    if (options.mode != "cancel") != (options.workspace_binary is not None):
        parser.error("fact modes require --workspace-binary")
    if not (2 <= options.samples <= 20 if options.diagnostic else options.samples == 20):
        parser.error("use 20 formal samples, or 2–20 diagnostic samples")
    sys.exit(run(options))
