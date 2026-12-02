#!/usr/bin/env python3
"""Validate the Forge, browser relay, and desktop receiver against host IPC."""

import argparse
import hashlib
import json
from pathlib import Path
import runpy


WIRE_HELPER = Path(__file__).with_name("validate-running-task-handover.py")
SCHEMA = "jterm-browser-native-gui-wire/v1"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def command_calls(frames, peers):
    connections = {}
    for frame in frames:
        pair = frame["connection"]
        require(pair in peers, "Workspace socket is missing kernel credentials")
        connection = connections.setdefault(pair, {"request": [], "reply": []})
        connection[frame["direction"]].append(frame)

    calls = []
    for pair, connection in connections.items():
        require(len(connection["request"]) == 1, "Expected one Workspace command per socket")
        require(len(connection["reply"]) <= 1, "Unexpected Workspace reply on the command socket")
        request = connection["request"][0]
        envelope = request["data"]["Command"]
        require(envelope["version"] == 2, "Unexpected Workspace protocol version")
        command = envelope["command"]
        if isinstance(command, str):
            name, arguments = command, {}
        else:
            require(len(command) == 1, "Ambiguous Workspace command")
            name, arguments = next(iter(command.items()))
        response = connection["reply"][0] if connection["reply"] else None
        calls.append({
            "name": name,
            "arguments": arguments,
            "pid": peers[pair]["pid"],
            "request_line": request["line"],
            "reply_line": response["line"] if response else None,
            "reply": response["data"]["Reply"] if response else {},
        })
    return sorted(calls, key=lambda call: call["request_line"])


def selected(calls, name, pid=None):
    return [call for call in calls if call["name"] == name and (pid is None or pid == call["pid"])]


def one(calls, message):
    require(len(calls) == 1, message)
    return calls[0]


def native_reply(call):
    value = call["reply"].get("Ok")
    return value.get("Native") if isinstance(value, dict) else None


def snapshot(call):
    value = native_reply(call)
    require(value is not None, "Workspace did not return a native task snapshot")
    return value["snapshot"]


def control(call):
    value = native_reply(call)
    require(value is not None and value["control"], "Workspace did not transfer the controller lease")
    return value["control"]


def task_identity(task):
    return tuple(task[key] for key in ("id", "repo_root", "worktree_path", "branch", "base_commit"))


def validate_calls(calls, evidence):
    actors = evidence["processes"]
    forge, relay, receiver = (actors[name]["pid"] for name in ("forge", "relay", "receiver"))
    require(len({forge, relay, receiver}) == 3 and min(forge, relay, receiver) > 0,
            "Forge, relay, and desktop receiver must have distinct process identities")
    workspace_id, incarnation = evidence["task_id"], evidence["incarnation"]
    epoch, approval_id = evidence["runtime_epoch"], evidence["approval_id"]
    provider = evidence["provider"]

    start = one(selected(calls, "StartNative"), "Expected exactly one Workspace task launch")
    require(start["pid"] == forge, "The task must be launched by the real Forge process")
    source_task = start["arguments"]["launch"]["task"]
    require(source_task["provider"] == "codex", "The launched task is not the Codex fixture")
    expected = task_identity(source_task)
    original = control(start)
    require(original["id"] == workspace_id and original["incarnation"] == incarnation,
            "Forge did not acquire the reported task and incarnation")

    def is_target(call):
        return call["arguments"].get("id") == workspace_id and call["arguments"].get("epoch") == epoch

    browser_attach = one([call for call in selected(calls, "AttachRunningNative", relay)
                          if is_target(call) and native_reply(call)],
                         "Expected one successful attachment by the browser relay")
    conflict = one([call for call in selected(calls, "AttachRunningNative") if is_target(call)
                    and call["request_line"] < browser_attach["request_line"]
                    and "Another live view controls" in call["reply"].get("Err", "")],
                   "The browser must see the existing Forge controller conflict")
    require(conflict["pid"] not in {forge, relay, receiver},
            "The denied browser attempt must use a separate connection process")
    browser_control = control(browser_attach)
    attached = snapshot(browser_attach)
    require(attached["view"]["provider_thread_id"] == provider["thread"]
            and any(item["id"] == approval_id for item in attached["view"]["pending_approvals"]),
            "The browser relay did not receive the original pending approval and provider thread")

    decline = one(selected(calls, "DeclineRunningNative"), "Expected one native approval decline")
    prompt = one(selected(calls, "PromptRunningNative"), "Expected one native follow-up")
    for call in (decline, prompt):
        arguments = call["arguments"]
        require(call["pid"] == relay and arguments["control"] == browser_control and arguments["epoch"] == epoch,
                "A browser mutation used another process, lease, or runtime epoch")
        require(native_reply(call) is not None, "The host did not accept a browser mutation")
    require(decline["arguments"]["approval_id"] == approval_id, "A different approval was declined")
    require(decline["arguments"]["operation"] != prompt["arguments"]["operation"],
            "The two browser mutations reused an operation identity")
    follow_up = prompt["arguments"]["text"]
    require("AETHER_NATIVE_FOLLOWUP_WITNESS" in follow_up, "The browser follow-up did not reach Workspace")

    reads = [call for call in selected(calls, "ReadRunningNative", relay)
             if native_reply(call) and call["arguments"]["control"] == browser_control]

    def reviewed(before, previous, predicate):
        revision = before["arguments"]["sequence"]
        return any(call["reply_line"] < before["request_line"] and snapshot(call)["sequence"] == revision
                   and predicate(snapshot(call)) for call in previous)

    require(reviewed(decline, [browser_attach, *reads], lambda value:
                     any(item["id"] == approval_id for item in value["view"]["pending_approvals"])),
            "The decline did not use a revision previously read by this browser lease")
    require(reviewed(prompt, [decline, *reads], lambda value: value["can_prompt"]),
            "The follow-up did not use an acknowledged, ready revision")

    released = one([call for call in selected(calls, "DetachNative", relay)
                    if call["arguments"]["control"] == browser_control and call["reply"].get("Ok") == "Ack"],
                   "The browser relay did not release its Workspace lease")
    returns = [call for call in selected(calls, "AttachRunningNative", receiver)
               if is_target(call) and native_reply(call) and native_reply(call).get("control")]
    returned = one(returns, "The returning desktop GUI must acquire exactly one new live lease")
    finished = snapshot(returned)
    require("AETHER_NATIVE_FOLLOWUP_RESPONSE" in finished["view"]["agent_text"]
            and finished["view"]["provider_thread_id"] == provider["thread"]
            and finished["view"]["completed_turns"] == 2,
            "The receiver did not reacquire the same provider output and thread")

    for call in (browser_attach, decline, prompt, returned):
        current = snapshot(call)
        require(task_identity(current["task"]) == expected and current["id"] == workspace_id
                and current["incarnation"] == incarnation and current["runtime_epoch"] == epoch,
                "Task, worktree, incarnation, or runtime changed during transfer")
    generations = {lease["generation"] for lease in (original, browser_control, control(returned))}
    require(len(generations) == 3, "Each handoff must grant a fresh controller generation")
    require(start["request_line"] < conflict["request_line"] < browser_attach["request_line"]
            < decline["request_line"] < prompt["request_line"] < released["request_line"]
            < returned["request_line"], "Workspace commands do not establish the required handoff order")

    for call in selected(calls, "ControlNative"):
        action = call["arguments"]["action"]
        kind = action if isinstance(action, str) else next(iter(action))
        require(call["pid"] in {forge, receiver} and kind in {"Policy", "Finish"},
                "An unexpected generic native mutation occurred during the handoff")

    require(evidence["provider_starts"] == [provider], "The provider must start exactly once")
    require(evidence["approval_receipts"] == [{"decision": "decline"}], "The provider did not record one decline")
    followups = evidence["followups"]
    require(len(followups) == 1 and followups[0]["pid"] == provider["pid"]
            and followups[0]["thread"] == provider["thread"] and follow_up in followups[0]["text"],
            "The follow-up was not consumed once by the original provider PID and thread")

    return {
        "schema": SCHEMA,
        "passed": True,
        "task_id": workspace_id,
        "incarnation": incarnation,
        "runtime_epoch": epoch,
        "approval_id": approval_id,
        "provider_pid": provider["pid"],
        "provider_thread": provider["thread"],
        "processes": actors,
        "wire_lines": {name: call["request_line"] for name, call in (
            ("forge_launch", start), ("browser_conflict", conflict), ("browser_attach", browser_attach),
            ("browser_decline", decline), ("browser_followup", prompt), ("browser_release", released),
            ("desktop_receiver", returned),
        )},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--wire", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    for role in ("forge", "receiver", "relay"):
        parser.add_argument(f"--{role}-sha256", required=True)
    args = parser.parse_args()

    helpers = runpy.run_path(str(WIRE_HELPER))
    evidence = helpers["read_json"](args.evidence)
    require(evidence["passed"] and evidence["receiver_visible_response"],
            "The desktop receiver did not display the follow-up response")
    for role in ("forge", "receiver", "relay"):
        identity = evidence["processes"][role]
        expected = getattr(args, f"{role}_sha256")
        require(len(expected) == 64 and all(character in "0123456789abcdef" for character in expected)
                and identity["exe_sha256"] == expected and int(identity["start_ticks"]) > 0,
                f"The live {role} process did not match its independently pinned executable")
    frames, peers = helpers["parse_wire"](args.wire)
    require(len({item["uid"] for item in peers.values()}) == 1, "Unexpected Workspace peer user")
    result = validate_calls(command_calls(frames, peers), evidence)
    result.update(evidence_sha256=hashlib.sha256(args.evidence.read_bytes()).hexdigest(),
                  wire_sha256=hashlib.sha256(args.wire.read_bytes()).hexdigest())
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(args.output)


if __name__ == "__main__":
    main()
