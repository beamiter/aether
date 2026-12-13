"""Transfer the executed plan from Aether to one actual native receiver."""

import hashlib
import json
import re

from native_eva_graphical_api import wire_frames


def configure_receiver(session, app):
    if app in ("anvil", "forge"):
        from gtk_ui import configure_session
    else:
        from rust_ui import configure_session

    configure_session(session, app)
    if app == "frost":
        session.env.update(WGPU_BACKEND="gl", LP_NUM_THREADS="2")


def prepare_gtk_receiver(session, project, args, output, wait):
    from gtk_ui import GtkCreationUI, start_accessibility

    app = args.receiver_app
    assert getattr(session, "_gtk_creation_prepared", None) == app
    session.env["SHELL"] = "/bin/bash"
    session.env["GTK_A11Y"] = "atspi"
    start_accessibility(session)

    def place(index, name, window):
        session.command("xdotool", "windowsize", window, "1500", "1000")
        session.command("xdotool", "windowmove", window, "0", "0")
        session.focus(name)

    session.launch_host(1, instance="plan-receiver", place_window=place)
    ui = GtkCreationUI(session, app, instance="plan-receiver")
    if app == "anvil":

        def current_failure_status():
            node = ui._visible("Failed", role="label")
            return {
                "label": node["name"],
                "role": node["role"],
                "observed_exit_code": None,
            }

        ui._source_failure_status = current_failure_status

    repo = session.root / "receiver-repository"
    repo.mkdir(mode=0o700)
    ui.run_failed_command(repo, profile=session.root / "profile")
    ui.wait_failed_fact(session.root / "profile")

    def eva_button():
        matches = [
            node
            for node in ui._probe_state({"kind": "button"})["nodes"]
            if re.fullmatch(r"Eva(?:\s+[0-9]+)?", node.get("name", ""))
        ]
        return matches[0] if len(matches) == 1 else None

    ui._click(
        wait("owned Eva toolbar button", eva_button), label="transfer_work_card_open"
    )
    ui._visible("Message Eva", kind="editable")
    editor = args.gtk_plan_editor.resolve(strict=True)

    def activate(name):
        def found():
            node = ui._probe({"name": name, "kind": "button"})
            return node if node and node.get("sensitive") else None

        ui._click(wait("enabled " + name, found), label="plan_transfer_" + name)

    def field(name, value):
        ui._visible(name, kind="editable")
        result = session.command(
            "/usr/bin/python3", str(editor), str(ui.pid), name, value, timeout=10
        )
        assert json.loads(result.stdout)["text"] == value

    def read(name):
        wait(
            "native readable " + name,
            lambda: any(
                node.get("role") in ("text", "entry")
                for node in ui._probe_state({"name": name})["nodes"]
            ),
        )
        return json.loads(
            session.command(
                "/usr/bin/python3", str(editor), str(ui.pid), name, "--read", timeout=10
            ).stdout
        )["text"]

    activate("Memory and appearance")
    activate("Memory · inspect / propose / review")
    field("Eva project scope ID", project)
    activate("Assign named project to current pane context")
    activate("Project plans")
    activate("Transfer plan control")
    address = read("Plan receiver address")

    def claim(offer):
        field("Plan transfer code", offer)
        activate("Claim plan")
        activate("Refresh plans")

    def review(task_id):
        ui._click(
            ui._visible("Choose a plan", kind="button"), label="receiver_plan_picker_open"
        )
        wait(
            "receiver plan chooser opened",
            lambda: any(
                "Build the reviewed fixture" in node.get("name", "")
                for node in ui._probe_state({})["nodes"]
            ),
        )
        ui._keys("End", "Return")
        activate("Review plan")
        wait(
            "transferred proof in GTK",
            lambda: any(task_id in node.get("name", "") for node in ui._probe_state({})["nodes"]),
        )
        session.command("import", "-window", "root", str(output / f"{app}-transferred-plan.png"))

    return address, claim, review, {
        "input": "actual native DOM and GTK accessibility controls",
        "gtk_helper": {
            "path": str(editor),
            "sha256": hashlib.sha256(editor.read_bytes()).hexdigest(),
        },
    }


def exercise(session, driver, project, plan, checked, args, output, wait):
    app = args.receiver_app
    if app in ("anvil", "forge"):
        address, claim, review, evidence = prepare_gtk_receiver(session, project, args, output, wait)
    else:
        from eva_plan_transfer_rust import prepare_rust_receiver

        address, claim, review, evidence = prepare_rust_receiver(session, project, app, output, wait)
    receiver = json.loads(address)
    assert receiver["project_id"] == project and receiver["host_id"].startswith(app + "-")
    session.focus("original")
    wait(
        "actual narrow tiled source viewport",
        lambda: driver.execute("return innerWidth < 900"),
    )
    source_viewport = driver.execute("return {width:innerWidth,height:innerHeight}")

    def click(selector):
        driver.execute(
            "document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'})",
            [selector],
        )
        try:
            driver.click(selector)
        except Exception:
            state = driver.execute(
                """return (() => { const e = document.querySelector(arguments[0]); return {html:e.outerHTML,rect:e.getBoundingClientRect().toJSON(),width:innerWidth,height:innerHeight,ancestors:Array.from((function*(n){while(n){yield n;n=n.parentElement}})(e)).map(n=>({tag:n.tagName,id:n.id,hidden:n.hidden,open:n.open,display:getComputedStyle(n).display,rect:n.getBoundingClientRect().toJSON()}))}; })()""",
                [selector],
            )
            (output / "transfer-dom-failure.json").write_text(
                json.dumps(state, indent=2)
            )
            raise

    if not driver.execute("return document.querySelector('#eva-plans').open"):
        click("#eva-plans > summary")

    def coordinator_frames():
        wire = (output / "coordinator-ipc.strace").read_text(errors="replace").splitlines()
        return [frame for _, _, frame in wire_frames(wire)]

    # The source already has a catalog. Its old Review button can still be
    # enabled when the click is queued behind a focus-change snapshot.
    before_refresh = len(coordinator_frames())
    click("#eva-plans-refresh")
    wait(
        "fresh plan catalog returned to the original source",
        lambda: any(
            frame.get("type") == "plan_catalog"
            and frame.get("context", {}).get("host_id") == checked["receipt"]["executor"]
            and any(row["plan_id"] == plan for row in frame.get("plans", []))
            for frame in coordinator_frames()[before_refresh:]
        ),
    )
    wait(
        "source saved plan available",
        lambda: driver.execute(
            "return document.hasFocus() && document.querySelector('#eva-plans-list').value === arguments[0] && "
            "!document.querySelector('#eva-plans-review').disabled",
            [plan],
        ),
    )
    click("#eva-plans-review")
    wait(
        "source plan review visible",
        lambda: driver.execute(
            "return !document.querySelector('#eva-plan-review').hidden"
        ),
    )
    if not driver.execute("return document.querySelector('#eva-plan-transfer').open"):
        click("#eva-plan-transfer > summary")
    driver.type("#eva-plan-transfer-destination", address)
    click("#eva-plan-transfer-export")
    offer = wait(
        "native plan transfer offer",
        lambda: driver.execute(
            "return document.querySelector('#eva-plan-transfer-offer').value || document.querySelector('#eva-plan-transfer-offer').textContent"
        ),
    )
    session.focus("plan-receiver")
    claim(offer)

    def receiver_catalog():
        return next(
            (
                f
                for f in reversed(coordinator_frames())
                if f.get("type") == "plan_catalog"
                and f.get("context") == receiver
                and any(p.get("plan_id") == plan for p in f.get("plans", []))
            ),
            None,
        )

    wait("receiver catalog contains transferred exact plan", receiver_catalog)
    review(checked["task_id"])
    ledger = json.loads((session.root / "profile/operations.json").read_text())
    records = ledger["records"] + list(ledger.get("retained", {}).values())
    record = next(
        r for r in records if r["op"]["operation_id"] == checked["operation_id"]
    )
    assert (
        record["op"]["state"] == "succeeded"
        and record["binding"]["created"] == checked["task_id"]
    )
    assert len((session.root / "native-provider-starts").read_text().splitlines()) == 1

    # A coordinator negotiating plan_repair_v1 returns the same node proof
    # plus repair evidence. Bind either response to the exact receiving
    # context and transferred plan before checking task and operation IDs.
    proof = wait(
        "receiver proof page for the exact plan",
        lambda: next((f for f in coordinator_frames()
                      if f.get("type") in ("plan_proof_page", "plan_repair_proof_page")
                      and f.get("context") == receiver
                      and f.get("plan_id") == plan), None),
    )
    built = next(n for n in proof["nodes"] if n["node_id"] == "build")
    dependent = next(n for n in proof["nodes"] if n["node_id"] == "verify")
    assert (
        built["operation_id"] == checked["operation_id"]
        and built["state"] == "completed"
    )
    assert (
        checked["task_id"] in json.dumps(built["proof"])
        and dependent["state"] == "ready"
    )
    frames = coordinator_frames()
    exported = next(f for f in frames if f.get("type") == "plan_transfer_export")
    claimed = next(f for f in frames if f.get("type") == "plan_transfer_claim")
    transferred = next(f for f in frames if f.get("type") == "plan_control_transferred")
    assert exported["plan_id"] == transferred["plan_id"] == plan
    assert exported["receiver"] == claimed["context"] == receiver
    assert claimed["code"] == offer and exported["evidence_digest"]
    assert any(
        f.get("type") == "plan_transfer_result"
        and f.get("status") == "plan_transfer_claimed"
        and f.get("plan_id") == plan
        for f in frames
    )
    (output / "native-transfer-ipc.json").write_text(
        json.dumps(
            {"export": exported, "claim": claimed, "source_revocation": transferred},
            indent=2,
        )
        + "\n"
    )
    result = {
        "passed": True,
        "receiver_app": app,
        "plan_id": plan,
        "source_viewport": source_viewport,
        "receiver": receiver,
        "source_operation": checked["operation_id"],
        "task_id": checked["task_id"],
        "provider_starts": 1,
        "replayed": False,
        **evidence,
    }
    (output / "native-transfer.json").write_text(json.dumps(result, indent=2) + "\n")
    return result
