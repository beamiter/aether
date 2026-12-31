"""Measure native Eva animation submissions using X11 frame timing receipts."""

from contextlib import closing
import json
import os
from pathlib import Path
import sys
import time


TRACE_PREFIX = "AETHER_EVA_ANIMATION "
FRAME_PROTOCOL = "_NET_WM_FRAME_TIMINGS"


def trace_events(log, window):
    events = []
    with log.open(errors="replace") as source:
        for line in source:
            if not line.startswith(TRACE_PREFIX) or not line.endswith("\n"):
                continue
            event = json.loads(line.removeprefix(TRACE_PREFIX))
            if event["x11_window"] != window:
                continue
            assert event["protocol"] == FRAME_PROTOCOL and event["serial"] > 0
            assert min(event["frame_counter"], event["submissions"]) >= 0 and event["presented_ns"] > 0
            if events:
                previous = events[-1]
                assert event["serial"] > previous["serial"]
                assert event["presented_ns"] >= previous["presented_ns"]
                assert event["submissions"] >= previous["submissions"]
                assert event["previous"] == previous["mode"]
            events.append(event)
    return events


def interval(mode, beginning, ending, dwell):
    assert beginning["mode"] == mode and ending["previous"] == mode and ending["mode"] != mode
    assert beginning["x11_window"] == ending["x11_window"]
    assert ending["presented_ns"] - beginning["presented_ns"] >= round(dwell * 1_000_000_000)
    return dict(mode=mode, counter="eva_animation_submissions", started_ns=beginning["presented_ns"],
                ended_ns=ending["presented_ns"], submissions_before=beginning["submissions"],
                submissions_after=ending["submissions"])


def measure(driver, fixtures, command, jwm_command, root, endpoint, binary, companion_tests, dwell):
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi

    sys.path.insert(0, str(companion_tests.resolve(strict=True)))
    import ipc_contracts
    from history_contracts import HistoryPeer

    ipc_contracts.SESSION = "aether-x11-qa"
    wait = fixtures["wait_for"]
    driver.click("#open-integrated")
    wait(lambda: driver.execute(fixtures["READ"])["writable"], "the exact jsh pane was not writable")
    jwm_command("toggle_floating")
    driver.command("POST", "/window/rect", {"width": 880, "height": 720})
    wait(lambda: driver.execute("return Math.abs(innerWidth-880)<18 && devicePixelRatio===1"),
         "Aether did not settle on its wide native slot")

    active = command("xdotool", "getactivewindow")
    pid = int(command("xdotool", "getwindowpid", active))
    process = Path("/proc") / str(pid)

    def process_start():
        assert (process / "exe").samefile(binary)
        return int((process / "stat").read_text().rpartition(") ")[2].split()[19])

    started = process_start()
    window = int(active)
    log = root / "webdriver.log"
    assert endpoint.is_socket() and endpoint.parent.stat().st_uid == os.getuid()
    environ = (process / "environ").read_bytes().split(b"\0")
    assert b"EVA_COMPANION_SOCKET=" + os.fsencode(endpoint) in environ
    assert b"XDG_SESSION_ID=aether-x11-qa" in environ

    def observe(predicate, description):
        return wait(lambda: next((row for row in trace_events(log, window) if predicate(row)), None),
                    description)

    def transition(mode, previous, since):
        return observe(lambda row: row["mode"] == mode and row["previous"] == previous
                       and row["presented_ns"] > since, f"no native {previous} to {mode} receipt")

    Atspi.init()

    def body_rect():
        pending = [Atspi.get_desktop(0)]
        while pending:
            widget = pending.pop()
            if widget is None:
                continue
            role = widget.get_role()
            if (role == Atspi.Role.DRAWING_AREA and widget.get_process_id() == pid
                    and widget.get_name()
                    and widget.get_state_set().contains(Atspi.StateType.SHOWING)):
                return widget.get_extents(Atspi.CoordType.WINDOW)
            if role not in (Atspi.Role.DOCUMENT_WEB, Atspi.Role.DOCUMENT_FRAME):
                pending.extend(widget.get_child_at_index(i) for i in range(widget.get_child_count()))
        return None

    def toggle(selector):
        driver.click("#eva-open")
        if not driver.execute("return document.querySelector('#eva-window').open"):
            driver.click("#eva-window > summary")
        driver.click(selector)
        driver.click("#eva-close")

    with closing(HistoryPeer(endpoint, "aether-animation-settings")) as controls:
        def appearance(motion):
            controls.send({"type": "appearance", "skin": "cat", "motion": motion})
            controls.until("appearance", lambda row: row["motion"] == motion and row["skin"] == "cat")

        appearance("full")
        initial = observe(lambda row: row["mode"] == "animated", "the native body was not animated")
        moving = observe(lambda row: row["mode"] == "animated" and row["submissions"] > initial["submissions"],
                         "Full motion did not submit a changed native body frame")
        appearance("static")
        static = transition("static", "animated", moving["presented_ns"])
        time.sleep(dwell)
        appearance("full")
        resumed = transition("animated", "static", static["presented_ns"])

        toggle("#eva-show-body")
        hidden = transition("hidden", "animated", resumed["presented_ns"])
        time.sleep(dwell)
        toggle("#eva-show-body")
        shown = transition("animated", "hidden", hidden["presented_ns"])
        moving_after = observe(lambda row: row["mode"] == "animated" and row["submissions"] > shown["submissions"],
                               "Full motion did not resume native animation after showing the body")

        def resize(width, expect_height):
            driver.command("POST", "/window/rect", {"width": width, "height": 720})
            wait(lambda: driver.execute(
                "return Math.abs(innerWidth-arguments[0])<18 && Math.abs(innerHeight-arguments[1])<4",
                [width, expect_height]), "the native body did not adapt to the available space")

        def body_size(width):
            rect = body_rect()
            return rect and rect.width == width and rect

        pane = driver.execute(fixtures["READ"])["current_tab"]
        assert pane, "resizing Eva must start from a live local tab"
        compact = driver.execute("return innerHeight")
        first = wait(lambda: body_size(120), "missing compact Eva")
        wait(lambda: (r := body_rect()) and (abs(r.x-first.x) + abs(r.y-first.y)) >= 8,
             "the idle resident never moved across the terminal")
        toggle("#eva-expand")
        wait(lambda: body_size(300), "missing expanded Eva")
        large = driver.execute("return innerHeight")
        assert compact == large, "expanding Eva reduced the terminal height"
        command("import", "-window", active, str(root / "expanded-body.png"))
        resize(620, compact)
        wait(lambda: body_size(84), "narrow window did not show the mini body")
        resize(880, compact)
        wait(lambda: body_size(300), "widening did not restore the expanded body")
        resize(360, compact)
        wait(lambda: body_rect() is None, "the body did not hide in the narrow window")
        resize(880, compact)
        wait(lambda: body_size(300), "the expanded body did not return")
        toggle("#eva-expand")
        wait(lambda: body_size(120), "the compact body did not return")
        assert driver.execute(fixtures["READ"])["current_tab"] == pane

    assert process_start() == started
    samples = [interval("static", static, resumed, dwell), interval("hidden", hidden, shown, dwell)]
    passed = all(sample["submissions_before"] == sample["submissions_after"] for sample in samples)
    return dict(result="passed" if passed else "failed", animation_intervals=samples,
                webview_heights=dict(compact=compact, expanded=large),
                trace_observations=trace_events(log, window), active_control=[initial, moving, shown, moving_after],
                x11_window=window, x11_window_pid=pid, x11_window_process_start_ticks=started)


def write_case_reports(root, result):
    hashes = {name: result[key] for name, key in (
        ("aether", "binary_sha256"), ("jcompaniond", "daemon_sha256"), ("jwm", "jwm_sha256"),
        ("jsh", "jsh_sha256"),
    )}
    for sample in result["animation_intervals"]:
        case = f"performance.aether.{sample['mode']}_animation_submissions_zero"
        outcome = "passed" if sample["submissions_before"] == sample["submissions_after"] else "failed"
        report = dict(result, schema="eva-candidate-probe/v1", scope="native_animation",
                      clock="CLOCK_MONOTONIC", binary_sha256=hashes, animation_sample=sample,
                      result=outcome, cases={case: outcome})
        (root / f"{case}.json").write_text(json.dumps(report, indent=2) + "\n")
