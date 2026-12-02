#!/usr/bin/env python3
"""Independently validate native handover artifacts and kernel-peer-correlated IPC."""

import argparse
import ast
import hashlib
import json
from pathlib import Path
import re

SCHEMA = "jterm-running-task-handover/v1"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON field")
        result[key] = value
    return result


def read_json(path):
    return json.loads(Path(path).read_text(), object_pairs_hook=unique_object)


def parse_wire(path):
    """Reassemble successful host socket syscalls, including strace resumed calls.

    Socket inode pairs bind credentials across dup'd descriptors and worker
    threads. Never attribute ordinary file reads to a thread's previous socket.
    Missing credentials, partial frames and duplicate JSON fields fail closed.
    """
    descriptor = re.compile('UNIX-STREAM:\\[(\\d+)->(\\d+),"[^\\"]*/host.sock"')
    literal = re.compile('"(?:\\\\.|[^"\\\\])*"')
    pending, peers, buffers, frames = ({}, {}, {}, [])
    for number, line in enumerate(Path(path).read_text().splitlines(), 1):
        thread = re.match("(\\d+) ", line)
        if thread is None:
            continue
        thread = thread[1]
        resumed = re.search("<\\.\\.\\. (\\w+) resumed>", line)
        if resumed:
            call = pending.pop(thread, None)
            if call is None or call["pair"] is None:
                continue
            tail = line
        else:
            operation = re.search("\\b(getsockopt|recvfrom|sendto|read|write)\\(", line)
            if operation is None:
                continue
            matched = descriptor.search(line)
            call = {
                "operation": operation[1],
                "pair": tuple(matched.groups()) if matched else None,
                "line": number,
                "payload": b"",
            }
            tail = line[matched.end() :] if matched else ""
        if call["pair"] is not None:
            credentials = re.search("\\{pid=(\\d+), uid=(\\d+), gid=(\\d+)\\}", tail)
            if call["operation"] == "getsockopt" and credentials:
                value = dict(zip(("pid", "uid", "gid"), map(int, credentials.groups())))
                require(
                    call["pair"] not in peers or peers[call["pair"]] == value,
                    "socket kernel peer changed",
                )
                peers[call["pair"]] = value
            if call["operation"] != "getsockopt":
                strings = literal.findall(tail)
                if strings:
                    require(len(strings) == 1, "ambiguous syscall payload")
                    call["payload"] = ast.literal_eval(strings[0]).encode("latin1")
        if "<unfinished ...>" in line:
            pending[thread] = call
            continue
        if call["pair"] is None or call["operation"] == "getsockopt":
            continue
        returned = re.search("= (-?\\d+)(?:\\s|$)", line)
        if returned is None or int(returned[1]) <= 0:
            continue
        count = int(returned[1])
        require(len(call["payload"]) >= count, "truncated host socket syscall payload")
        direction = "request" if call["operation"] in {"read", "recvfrom"} else "reply"
        key = (call["pair"], direction)
        data = buffers.get(key, b"") + call["payload"][:count]
        while b"\n" in data:
            raw, data = data.split(b"\n", 1)
            if not raw.strip():
                continue
            value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
            expected = "Command" if direction == "request" else "Reply"
            require(
                isinstance(value, dict) and set(value) == {expected},
                "wrong socket frame direction",
            )
            frames.append(
                {
                    "line": call["line"],
                    "connection": call["pair"],
                    "direction": direction,
                    "data": value,
                }
            )
        buffers[key] = data
    require(
        all((not value.strip() for value in buffers.values())),
        "incomplete host socket frame",
    )
    require(frames, "no native Workspace frames")
    return (frames, peers)


def validate_provenance(root, report, candidate_path, artifacts_path):
    require(report.get("schema") == SCHEMA, "wrong handover report schema")
    provenance = report["provenance"]
    require(
        provenance["candidate_sha256"] == digest(candidate_path),
        "wrong candidate input",
    )
    require(
        provenance["artifacts_sha256"] == digest(artifacts_path), "wrong artifact input"
    )
    candidate, artifacts = (read_json(candidate_path), read_json(artifacts_path))
    require(
        digest(root / "inputs/candidate.json") == digest(candidate_path)
        and digest(root / "inputs/artifacts.json") == digest(artifacts_path),
        "archived version inputs differ",
    )
    for name, expected in provenance["archived_inputs"].items():
        require(
            Path(name).name == name and digest(root / "inputs" / name) == expected,
            "missing or changed archived input",
        )
    for name in ("forge", "aether", "jterm_core", "jcompanion"):
        require(
            provenance["sources"][name]["commit"]
            == candidate["repositories"][name]["commit"],
            "source revision differs from candidate",
        )
    for binary, name in (("jsh", "shell"), ("jwm", "wm")):
        require(
            report["binaries"][binary] == provenance["auxiliary"][name]["sha256"],
            "wrong private fixture executable",
        )
    for name, area, repo, target in (
        ("forge", "builds", "forge", "forge"),
        ("aether", "builds", "aether", "tauri-terminal-lab"),
        ("jterm-sessiond", "services", "jterm_core", "jterm-sessiond"),
        ("jcompaniond", "services", "jcompanion", "jcompaniond"),
    ):
        expected = artifacts[area][name]
        require(
            provenance["executables"][name]["sha256"] == expected["sha256"],
            "wrong executable provenance",
        )
        if area == "builds":
            require(
                report["binaries"][name] == expected["sha256"], "wrong GUI executable"
            )
            receipt = read_json(root / "inputs" / f"{name}-build-receipt.json")
            require(
                receipt["source_revision"] == candidate["repositories"][repo]["commit"]
                and receipt["status"] == "passed",
                "wrong GUI build source",
            )
        else:
            require(
                expected["commit"] == candidate["repositories"][repo]["commit"],
                "wrong service revision",
            )
            require(
                report["binaries"][name] == expected["sha256"],
                "wrong running service executable",
            )
        cargo = root / "inputs" / f"{name}-cargo.jsonl"
        require(
            digest(cargo)
            == expected.get("build_json_sha256", expected.get("build_sha256")),
            "wrong Cargo log",
        )
        messages = [
            json.loads(line) for line in cargo.read_text().splitlines() if line.strip()
        ]
        rows = [
            item
            for item in messages
            if item.get("reason") == "compiler-artifact"
            and item.get("target", {}).get("name") == target
            and item.get("executable")
            and (item.get("profile", {}).get("test") is False)
        ]
        require(
            len(rows) == 1 and rows[0]["executable"] == expected["build_path"],
            "wrong Cargo executable",
        )
        require(
            [
                item.get("success")
                for item in messages
                if item.get("reason") == "build-finished"
            ]
            == [True],
            "Cargo build was not successful",
        )
        if area == "builds":
            require("eva-handoff-recovery" in rows[0]["features"], "wrong GUI feature")


def validate(root, candidate_path, artifacts_path):
    r = read_json(root / "report.json")
    validate_provenance(root, r, candidate_path, artifacts_path)
    require(r["passed"], r.get("error", "actual GUI run failed"))
    forge, aether = (r["forge_pid"], r["aether_pid"])
    require(forge != aether, "distinct GUI PIDs required")
    frames, peer = parse_wire(root / "workspace-wire.strace")
    wire = root / "workspace-wire.strace"
    connections = {}
    for f in frames:
        pair = f["connection"]
        require(pair in peer, "kernel peer missing")
        f["peer"] = peer[pair]
        entry = connections.setdefault(
            pair, {"peer": peer[pair], "requests": [], "replies": []}
        )
        entry["requests" if f["direction"] == "request" else "replies"].append(f)
    requests = [x for x in frames if x["direction"] == "request"]
    replies = [x for x in frames if x["direction"] == "reply"]

    def command(frame):
        value = frame["data"]["Command"]["command"]
        return (value, {}) if isinstance(value, str) else next(iter(value.items()))

    def cases(name, pid=None):
        return [
            x
            for x in requests
            if command(x)[0] == name and (pid is None or x["peer"]["pid"] == pid)
        ]

    def native_control(connection):
        values = [
            f["data"]["Reply"].get("Ok", {}).get("Native", {}).get("control")
            for f in connections[tuple(connection)]["replies"]
        ]
        return next((x for x in values if x))

    (start,) = cases("StartNative")
    require(
        start["peer"]["pid"] == forge,
        "handover invariant failed: start['peer']['pid'] == forge",
    )
    launch = command(start)[1]["launch"]
    require(
        launch["task"]["title"] == "Forge running migration witness",
        "handover invariant failed: launch['task']['title'] == 'Forge running migration witness'",
    )
    require(
        launch["task"]["brief"]["goal"]
        == "Review the fixture approval. Preserve this task while switching terminal views.",
        "handover invariant failed: launch['task']['brief']['goal'] == 'Review the fixture approval. Preserve this task while switching terminal views.'",
    )
    old = native_control(start["connection"])
    (detach,) = [
        x for x in cases("DetachNative", forge) if command(x)[1]["control"] == old
    ]
    require(
        any(
            (
                x["data"]["Reply"].get("Ok") == "Ack"
                for x in connections[tuple(detach["connection"])]["replies"]
            )
        ),
        "handover invariant failed: any((x['data']['Reply'].get('Ok') == 'Ack' for x in connections[tuple(detach['connection'])]['replies']))",
    )
    claims = cases("AttachRunningNative", aether)
    require(len(claims) == 2, "handover invariant failed: len(claims) == 2")
    accepted = [
        x
        for x in claims
        if any(
            (
                "Ok" in y["data"]["Reply"]
                for y in connections[tuple(x["connection"])]["replies"]
            )
        )
    ]
    require(len(accepted) == 1, "handover invariant failed: len(accepted) == 1")
    claim = accepted[0]
    new = native_control(claim["connection"])
    require(
        old["id"] == new["id"] == r["task_id"],
        "handover invariant failed: old['id'] == new['id'] == r['task_id']",
    )
    require(
        old["incarnation"] == new["incarnation"] == r["incarnation"],
        "handover invariant failed: old['incarnation'] == new['incarnation'] == r['incarnation']",
    )
    require(
        old["generation"] != new["generation"],
        "handover invariant failed: old['generation'] != new['generation']",
    )
    require(
        command(claim)[1]["epoch"] == r["runtime_epoch"],
        "handover invariant failed: command(claim)[1]['epoch'] == r['runtime_epoch']",
    )
    require(
        detach["line"] < claim["line"],
        "destination claimed before explicit source detach",
    )
    conflicts = []
    for reply in replies:
        if (
            reply["data"]["Reply"].get("Err")
            == "Another live view controls this native execution; detach it first"
        ):
            reqs = connections[tuple(reply["connection"])]["requests"]
            require(len(reqs) == 1, "handover invariant failed: len(reqs) == 1")
            conflicts.append(
                {
                    "pid": reply["peer"]["pid"],
                    "command": command(reqs[0])[0],
                    "request_line": reqs[0]["line"],
                    "reply_line": reply["line"],
                }
            )
    require(
        any(
            (
                x["pid"] == aether and x["command"] == "AttachRunningNative"
                for x in conflicts
            )
        ),
        "handover invariant failed: any((x['pid'] == aether and x['command'] == 'AttachRunningNative' for x in conflicts))",
    )
    require(
        any(
            (
                x["pid"] == forge
                and x["command"] == "AttachNative"
                and (x["request_line"] > claim["line"])
                for x in conflicts
            )
        ),
        "handover invariant failed: any((x['pid'] == forge and x['command'] == 'AttachNative' and (x['request_line'] > claim['line']) for x in conflicts))",
    )
    approvals = [
        frame
        for frame in cases("ControlNative")
        if isinstance(command(frame)[1]["action"], dict)
        and "Approval" in command(frame)[1]["action"]
    ]
    require(len(approvals) == 1, "expected one explicit approval response")
    approval = approvals[0]
    require(
        approval["peer"]["pid"] == aether
        and command(approval)[1]["control"] == new
        and command(approval)[1]["action"]["Approval"]["decision"]
        == {"Deny": {"reason": None}},
        "approval was not explicitly declined by the destination lease",
    )
    finishes = [
        frame
        for frame in cases("ControlNative")
        if command(frame)[1]["action"] == "Finish"
    ]
    require(
        len(finishes) == 1
        and finishes[0]["peer"]["pid"] == aether
        and command(finishes[0])[1]["control"] == new,
        "wrong explicit Finish authority",
    )
    (follow,) = cases("PromptRunningNative")
    require(
        follow["peer"]["pid"] == aether,
        "handover invariant failed: follow['peer']['pid'] == aether",
    )
    require(
        command(follow)[1]["control"] == new,
        "handover invariant failed: command(follow)[1]['control'] == new",
    )
    require(
        command(follow)[1]["epoch"] == r["runtime_epoch"],
        "handover invariant failed: command(follow)[1]['epoch'] == r['runtime_epoch']",
    )
    require(
        command(follow)[1]["text"]
        == "AETHER_NATIVE_FOLLOWUP_WITNESS keep the same running task",
        "handover invariant failed: command(follow)[1]['text'] == 'AETHER_NATIVE_FOLLOWUP_WITNESS keep the same running task'",
    )
    require(
        len(r["provider_starts"]) == 1
        and len(r["followups"]) == 1
        and (r["approval_receipts"] == [{"decision": "decline"}]),
        "handover invariant failed: len(r['provider_starts']) == 1 and len(r['followups']) == 1 and (r['approval_receipts'] == [{'decision': 'decline'}])",
    )
    require(
        r["followups"][0]["pid"] == r["provider"]["pid"]
        and r["followups"][0]["thread"] == r["provider"]["thread"],
        "handover invariant failed: r['followups'][0]['pid'] == r['provider']['pid'] and r['followups'][0]['thread'] == r['provider']['thread']",
    )
    require(
        "explicit_aether_finish" in [x["event"] for x in r["events"]],
        "handover invariant failed: 'explicit_aether_finish' in [x['event'] for x in r['events']]",
    )
    for f in requests:
        name, _ = command(f)
        if name not in ["InspectNative", "NativeCatalog"]:
            require(
                f["peer"]["pid"] in [forge, aether],
                ("non-GUI mutation", name, f["peer"]),
            )
    events = {x["event"]: x for x in r["events"]}
    before = events["forge_started"]["snapshot"]
    after = events["aether_took_control"]["snapshot"]
    final = events["same_agent_second_turn"]["snapshot"]
    require(
        all(
            (
                before[k] == after[k] == final[k]
                for k in ["id", "incarnation", "runtime_epoch"]
            )
        ),
        "handover invariant failed: all((before[k] == after[k] == final[k] for k in ['id', 'incarnation', 'runtime_epoch']))",
    )
    require(
        before["view"]["provider_thread_id"]
        == after["view"]["provider_thread_id"]
        == final["view"]["provider_thread_id"]
        == r["provider"]["thread"],
        "handover invariant failed: before['view']['provider_thread_id'] == after['view']['provider_thread_id'] == final['view']['provider_thread_id'] == r['provider']['thread']",
    )
    require(
        final["view"]["completed_turns"] == 2,
        "handover invariant failed: final['view']['completed_turns'] == 2",
    )
    require(
        events["forge_open"]["identity"]["pid"] == forge
        and events["aether_open"]["identity"]["pid"] == aether,
        "handover invariant failed: events['forge_open']['identity']['pid'] == forge and events['aether_open']['identity']['pid'] == aether",
    )
    for app, pid in (("forge", forge), ("aether", aether)):
        identity = events[app + "_open"]["identity"]
        require(
            identity["pid"] == pid
            and type(identity["start_ticks"]) is int
            and identity["start_ticks"] > 0
            and identity["exe_sha256"] == r["binaries"][app],
            "wrong live GUI executable identity",
        )
    result = {
        "passed": True,
        "scope": "Actual distinct GUI PIDs and real kernel-peer-correlated Workspace traffic; native input only for mutations. Old-view refusal is Forge normal reattach rejection, not an injected stale ControlNative token.",
        "forge": events["forge_open"]["identity"],
        "aether": events["aether_open"]["identity"],
        "task": r["task_id"],
        "incarnation": r["incarnation"],
        "runtime_epoch": r["runtime_epoch"],
        "thread": r["provider"]["thread"],
        "provider_pid": r["provider"]["pid"],
        "start_native_count": 1,
        "follow_up_count": 1,
        "provider_start_count": 1,
        "source_detach_line": detach["line"],
        "destination_attach_line": claim["line"],
        "fresh_control_generation": True,
        "old_view_and_destination_conflicts": conflicts,
        "all_mutations_from_exact_gui_pids": True,
        "wire": str(wire),
        "wire_sha256": hashlib.sha256(wire.read_bytes()).hexdigest(),
        "report": str(root / "report.json"),
        "report_sha256": hashlib.sha256(
            (root / "report.json").read_bytes()
        ).hexdigest(),
    }
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("evidence", "candidate", "artifacts"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    result = validate(
        args.evidence.resolve(strict=True),
        args.candidate.resolve(strict=True),
        args.artifacts.resolve(strict=True),
    )
    destination = args.output or args.evidence / "validation.json"
    destination.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
