#!/usr/bin/env python3
"""Exercise native Aether input and PTY ownership on a private Wayland compositor."""
import argparse
from collections import Counter
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import select
import shlex
import shutil
import socket
import subprocess
import tempfile
import time

# libwayland traces use either @ or # before an object ID. Keep the
# complete identifier so a different text input cannot satisfy the check.
IME_PREEDIT = re.compile(r'(zwp_text_input_v3[@#]\d+)\.preedit_string\("ni", 2, 2\)')


def native_process_wait_diagnostics(process, pidfd, same_identity):
    """Keep bounded process/wait metadata while the failed fixture is alive."""
    def read(path, limit=4096):
        try:
            with path.open("rb") as stream:
                return stream.read(limit).decode("utf-8", errors="replace")
        except OSError as error:
            return {"errno": error.errno}

    def task(path):
        raw = read(path / "stat")
        state = None
        if isinstance(raw, str) and ") " in raw:
            fields = raw.rsplit(") ", 1)[1].split()
            state = fields[0] if fields else None
        wait = read(path / "wchan", 128)
        if isinstance(wait, str):
            wait = wait.strip() if re.fullmatch(r"[A-Za-z0-9_\n]+", wait) else None
        stack = read(path / "stack")
        if isinstance(stack, str):
            stack = re.findall(r"\] ([A-Za-z0-9_.]+)(?:\+|\s)", stack)[:32]
        return {
            "state": state if state in set("RSDZTWtXxKWPIN") else None,
            "wait_channel": wait,
            "kernel_stack": stack,
        }

    path = Path(f"/proc/{process}")
    status = read(path / "status")
    allowed = {
        "State", "Threads", "CoreDumping", "VmRSS", "VmSwap",
        "voluntary_ctxt_switches", "nonvoluntary_ctxt_switches",
    }
    fields = {}
    if isinstance(status, str):
        for line in status.splitlines():
            key, separator, value = line.partition(":")
            if separator and key in allowed:
                fields[key] = value.strip()[:128]
    try:
        threads = sorted(path.joinpath("task").iterdir(), key=lambda node: int(node.name))[:16]
    except OSError:
        threads = []
    return {
        "pid": process,
        "kernel_exited": native_process_exited(pidfd),
        "original_birth_matches": same_identity(),
        "process": task(path),
        "status": fields,
        "threads": [{"tid": int(thread.name), **task(thread)} for thread in threads],
        "thread_limit": 16,
    }


def native_surface_presentations(trace):
    request = re.compile(r"wp_presentation[@#]\d+\.feedback\(wl_surface[@#](\d+),\s*"
                         r"new id wp_presentation_feedback[@#](\d+)\)")
    reply = re.compile(r"wp_presentation_feedback[@#](\d+)\.(presented|discarded)\(")
    pending = {}
    presented = Counter()
    for line in trace.read_text(errors="replace").splitlines():
        if match := request.search(line):
            pending[match[2]] = match[1]
        elif match := reply.search(line):
            surface = pending.pop(match[1], None)
            if surface is not None and match[2] == "presented":
                presented[surface] += 1
    return max(presented.values(), default=0)


def eva_residence(profile):
    return json.loads((profile / "residence.json").read_text())


def active_eva_body(profile):
    state = eva_residence(profile)
    return state["possible_body"] if state["phase"] == "active" else None


def exercise_eva_outputs(driver, fixtures, compositor, root, scale):
    """Move the same native window between distinct Sway outputs."""
    wait_for = fixtures["wait_for"]
    profile = root / "eva-profile"

    def output_has_window(name):
        def walk(node):
            if node.get("name") == "Aether" and node.get("type") in ("con", "floating_con"):
                return True
            return any(walk(child) for key in ("nodes", "floating_nodes") for child in node.get(key, []))

        return any(node.get("name") == name and walk(node) for node in compositor("-t", "get_tree")["nodes"])

    def move(name):
        result = compositor(f'[title="^Aether$"] move container to output {name}; focus output {name}')
        assert result and all(item["success"] for item in result), result
        wait_for(lambda: output_has_window(name), f"the native Aether window did not move to {name}")

    def active_body():
        return active_eva_body(profile)

    first_ratio = driver.execute("return devicePixelRatio")
    assert first_ratio == 1 and output_has_window("X11-1"), "Aether did not start on the 100% output"
    first = wait_for(active_body, "Eva did not present on its first output")
    first_presentations = native_surface_presentations(root / "sway.log")
    draft = driver.execute("return document.querySelector('#eva-message').value")
    assert draft, "the migration has no local draft to preserve"
    move("X11-2")
    second_ratio = wait_for(lambda: (ratio if (ratio := driver.execute("return devicePixelRatio")) > first_ratio else None),
                            "WebKit did not adapt to the second output's backing scale")
    second = wait_for(active_body, "Eva was not active on the second output")
    assert first["companion_id"] == second["companion_id"]
    assert driver.execute("return document.querySelector('#eva-message').value") == draft
    move("X11-1")
    wait_for(lambda: driver.execute("return devicePixelRatio") == first_ratio, "the WebKit backing scale did not return")
    final = wait_for(active_body, "Eva did not remain active on the return output")
    assert final["companion_id"] == first["companion_id"]
    assert driver.execute("return document.querySelector('#eva-message').value") == draft
    closer = compositor('[title="^Aether$"] kill')
    assert closer and all(item["success"] for item in closer), closer
    wait_for(lambda: final in eva_residence(profile)["retired_tokens"],
             "the final output did not acknowledge native retirement")
    return {"two_native_wayland_outputs": True, "output_scales": [1, scale],
            "backing_ratios": [first_ratio, second_ratio, first_ratio],
            "draft_retained_across_outputs": True, "final_output_exact_retirement": True,
            "presentations_before_move": first_presentations}


def native_process_exited(pidfd):
    """Kernel execution completion, including an exited but unreaped child."""
    observer = select.poll()
    observer.register(pidfd, select.POLLIN)
    return any(events & select.POLLIN for _, events in observer.poll(0))


def require_clean_native_exit(log):
    trace = log.read_text(errors="replace")
    assert not re.search(r"^thread .*panicked at |^panic in a function that cannot unwind|"
                         r"^thread caused non-unwinding panic", trace, re.M), \
        "Aether panicked while closing its native window"


def exercise_companion(driver, fixtures, profile, close_window, handoff=None, compact_test=None,
                       window_closed=None):
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib

    Atspi.init()
    wait_for = fixtures["wait_for"]

    def resident(process=None):
        pending = [Atspi.get_desktop(0)]
        while pending:
            node = pending.pop()
            if node is None:
                continue
            try:
                actual = node.get_role()
                if (actual == Atspi.Role.DRAWING_AREA and node.get_description() and node.get_state_set().contains(Atspi.StateType.SHOWING)
                        and (process is None or node.get_process_id() == process)):
                    return node
                if actual not in (Atspi.Role.DOCUMENT_WEB, Atspi.Role.DOCUMENT_FRAME):
                    pending.extend(node.get_child_at_index(i) for i in range(node.get_child_count()))
            except GLib.Error as error:
                if error.domain != "atspi_error" or error.message != "The application no longer exists":
                    raise
        return None

    def label(text):
        area = resident(process)
        return area and area.get_description() == text

    def active_body():
        return active_eva_body(profile)

    def retired(token):
        current = eva_residence(profile)
        expected_owner = current["possible_body"] is None or (handoff and current["possible_body"] != token)
        return expected_owner and token in current["retired_tokens"]

    def state():
        return driver.execute(fixtures["READ"])

    def current_writable():
        value = state()
        return value["current_tab"] if value["writable"] else None

    def received_status(outcome):
        try:
            ledger = json.loads((profile / "dialogue-index.json").read_text())
        except FileNotFoundError:
            return []
        return [record for record in ledger["results"] if record["status"] == outcome]

    area = wait_for(resident, "Eva's native overlay did not appear")
    process = area.get_process_id()
    process_birth = fixtures["birth"](process)
    assert process_birth is not None, "native Eva application has no live process identity"
    assert not active_body(), "a window without a local shell acquired Eva"
    driver.click("#open-integrated")
    first = wait_for(current_writable, "the integrated shell did not activate")
    token = wait_for(active_body, "the coordinator did not accept a native Aether body frame")
    assert token["host_id"].startswith("aether-")
    wait_for(lambda: label("Eva ready"), "the native Eva slot did not report its presented body")

    marker = "AETHER_EVA_PRIVATE_COMMAND_MARKER"
    first_pid_file = profile / 'first-owned-shell.pid'
    first_paint = r"printf '\033[2J\033[H\033[48;2;173;25;63m%20s\033[0m\r\n' ''; "
    driver.type("#ime-input", f"printf '%s' \"$$\" > {shlex.quote(str(first_pid_file))}; " + first_paint + f"printf '%s\\n' {marker}\ue007")
    wait_for(lambda: label("Command succeeded"), "Eva missed the first PTY's successful command")
    results = wait_for(lambda: received_status("succeeded"), "the shared coordinator missed the successful result")
    assert len(results) == 1 and results[0]["host_id"] == token["host_id"]
    first_identity = fixtures["shell_identity"](first_pid_file)
    wait_for(lambda: state()["pixel"] == [173, 25, 63, 255],
             "the first PTY did not present its distinct fixture pixels")

    def peer_ready():
        # Tab activation enables input before the new output subscription
        # has delivered jsh's first prompt. Workflows requires that prompt.
        current = state()
        tab = current["current_tab"]
        if (tab and tab != first and current["writable"] and current["split_enabled"]
                and driver.execute("return !document.querySelector('#workflows').disabled")):
            return tab
        return None

    driver.click("#new-jsh-tab")
    second = wait_for(peer_ready, "the peer shell did not reach a prompt with Split available")
    # Activate the menu button once, independent of its position as the
    # toolbar reflows around the new shell's controls.
    driver.type("#split-local", "\ue007")

    def split_peer_ready():
        current = state()
        return current["current_tab"] == second and current["split"] and label("Eva ready")

    try:
        wait_for(split_peer_ready, "the split peer did not present with Eva ready")
    except AssertionError:
        current = state()
        print(json.dumps({"case": "AETHER.EVA.SPLIT_FEEDBACK",
                          "peer_active": current["current_tab"] == second,
                          "split": current["split"], "split_enabled": current["split_enabled"],
                          "peer_painted": bool(current["peer_geometry"]),
                          "eva_ready": bool(label("Eva ready")),
                          "old_feedback": bool(label("Command succeeded"))}), flush=True)
        raise
    assert not label("Command succeeded")
    peer_pid_file = profile / 'peer-owned-shell.pid'
    peer_paint = r"printf '\033[2J\033[H\033[48;2;31;47;191m%20s\033[0m\r\n' ''; "
    driver.type("#ime-input", f"printf '%s' \"$$\" > {shlex.quote(str(peer_pid_file))}; " + peer_paint + "false\ue007")
    wait_for(lambda: label("Command failed"), "Eva missed the split peer's failed command")
    failures = wait_for(lambda: received_status("failed"), "the shared coordinator missed the failed result")
    assert len(failures) == 1 and failures[0]["task_id"] != results[0]["task_id"]
    assert failures[0]["host_id"] == token["host_id"]
    peer_identity = fixtures["shell_identity"](peer_pid_file)
    wait_for(lambda: state()["pixel"] == [31, 47, 191, 255]
             and state()["peer_pixel"] == [173, 25, 63, 255],
             "the split PTYs did not present their distinct fixture pixels")

    fixtures["click_tab"](driver, first)
    wait_for(lambda: label("Eva ready"), "returning to the first tab replayed previous feedback")

    def first_tab_presented():
        current = state()
        return (current["current_tab"] == first and current["split"]
                and current["pixel"] == [173, 25, 63, 255]
                and current["peer_pixel"] == [31, 47, 191, 255])

    wait_for(first_tab_presented,
             "the original split tab did not present its own and retained peer pixels")
    fixtures["close_without_stale_presentation"](driver, state, first_identity, peer_identity,
                                                "the original owned shell was not reaped")
    if state()["current_tab"] == second:
        wait_for(lambda: label("Eva ready"), "the resumed peer did not reset its companion feedback")
        assert not label("Command failed") and not label("Command succeeded"), "Close replayed completed feedback"
    else:
        wait_for(lambda: label("Eva follows the focused local shell."), "the closed tab kept its companion feedback")
    fixtures["click_tab"](driver, second)
    wait_for(lambda: label("Eva ready"), "the surviving tab inherited stale feedback")
    live_token = wait_for(active_body, "the surviving tab did not present its Eva body")
    assert live_token["host_id"] == token["host_id"]
    assert not label("Command failed")
    assert marker not in (profile / "dialogue-index.json").read_text()

    if handoff:
        live_token = handoff(process, live_token)
        wait_for(lambda: label("Eva ready"), "Aether did not resume its native slot after the handoff")
    if compact_test:
        def native_entry_visible():
            area = resident(process)
            return bool(area and area.get_name())

        live_token = compact_test(process, live_token, native_entry_visible)
        wait_for(lambda: label("Eva ready"), "Aether did not restore its native slot after expansion")
    # Pin the original process before closing. WebKitWebDriver may leave its
    # exited child as a zombie until it services its own reap; /proc birth then
    # remains unchanged even though no application code can execute anymore.
    with contextlib.ExitStack() as exit_observation:
        pidfd = os.pidfd_open(process)
        exit_observation.callback(os.close, pidfd)
        assert fixtures["birth"](process) == process_birth, "native Eva process identity changed before close"
        close_window(process)
        wait_for(lambda: retired(live_token), "closing Aether did not retire its exact presented body")
        try:
            wait_for(lambda: native_process_exited(pidfd),
                     "Aether stayed open after withdrawal was accepted")
        except AssertionError:
            try:
                state = Path(f'/proc/{process}/stat').read_text().rsplit(') ', 1)[1].split()[0]
            except (FileNotFoundError, ProcessLookupError):
                state = 'absent'
            print(json.dumps({'case': 'AETHER.EVA.PROCESS_EXIT', 'process_state': state,
                              'kernel_exited': native_process_exited(pidfd),
                              'original_birth_matches': fixtures['birth'](process) == process_birth}), flush=True)
            diagnostics = native_process_wait_diagnostics(
                process, pidfd, lambda: fixtures["birth"](process) == process_birth)
            (profile.parent / "native-eva-exit-failure.json").write_text(
                json.dumps(diagnostics, indent=2) + "\n")
            raise
        if window_closed is not None:
            wait_for(lambda: window_closed(process), "Aether's native window survived process exit")
        require_clean_native_exit(profile.parent / "webdriver.log")
    driver.session = None
    return {"case_id": "PRODUCT.COMPANION.001.NATIVE.001", "result": "passed",
            "native_body_presented_and_retired": True, "split_feedback_isolated": True,
            "opaque_success_and_failure_recorded": True, "window_closes_after_withdrawal": True}



def exercise_vim9(driver, fixtures, root, control, ime, keyboard, compositor):
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi

    Atspi.init()
    wait_for = fixtures["wait_for"]
    source = root / "Vim9 Wayland edit.txt"
    original = "AETHER_VIM9_WAYLAND\n"
    source.write_text(original, encoding="utf-8")

    def saved_text_is(expected):
        try:
            return source.read_text(encoding="utf-8") == expected
        except FileNotFoundError:
            # Vim may briefly rename the original while writing the replacement.
            return False

    def focused_window(node):
        if node["focused"]:
            return node
        for child in node["nodes"] + node["floating_nodes"]:
            window = focused_window(child)
            if window:
                return window
        return None

    def chooser_pid():
        window = focused_window(compositor("-t", "get_tree"))
        if window and window["name"] == "Open local file in Vim9":
            return window["pid"]
        return None

    def editor():
        return driver.execute("""
            const get = id => document.getElementById(id);
            const gui = get('vim9-render');
            return {source: get('vim9-screen').dataset.source, status: get('vim9-status').textContent,
                guiPainted: !gui.hidden && gui.getContext('2d').getImageData(0,0,32,32).data
                    .some((value,index) => index % 4 === 3 && value > 0),
                error: get('vim9-error').textContent, save: !get('vim9-save').disabled,
                release: !get('vim9-release').disabled, manual: get('vim9-fallback').checked};
        """)

    def vim_string(value):
        return "'" + str(value).replace("'", "''") + "'"

    def command(text):
        driver.type("#vim9-input", text + "\ue007")

    def source_fixture(name, script):
        # An absolute runner path can overflow the bounded key queue when
        # WebDriver sends the whole command before the PTY acknowledges it.
        fixture = root / "HOME" / f"{name}.vim"
        fixture.write_text(script, encoding="utf-8")
        command(f":source ~/{fixture.name}")

    def identity(name):
        receipt = root / name
        source_fixture(name, f"call writefile([string(getpid())], {vim_string(receipt)})\n")
        wait_for(lambda: receipt.is_file() and receipt.read_text().strip().isdigit(),
                 "Vim did not write its process identity")
        pid, birth = fixtures["shell_identity"](receipt)
        tty = Path(f"/proc/{pid}/fd/0").readlink()
        assert birth and tty.as_posix().startswith("/dev/pts/"), (pid, birth, tty)
        return pid, birth, tty

    driver.click("#vim9-workbench > summary")
    driver.type("#vim9-open", "\ue007")
    pid = wait_for(chooser_pid, "the native Wayland Vim9 chooser did not receive focus")
    dialog = wait_for(lambda: fixtures["vim9_file_chooser"](Atspi, pid),
                      "the Wayland file chooser did not expose its accessible window")
    keyboard("-k", "slash")
    fixtures["accept_vim9_file"](Atspi, dialog, source)
    wait_for(lambda: not fixtures["vim9_file_chooser"](Atspi, pid),
             "the Wayland file chooser did not accept the selected file")
    try:
        def native_editor():
            view = editor()
            return view["source"] == "vim9" and view["guiPainted"] and view["save"] and source.name in view["status"]

        wait_for(native_editor, "the selected file was not painted by the native Vim9 buffer", timeout=20)
        original_identity = identity("vim-identity-before")
        keyboard("i")
        wait_for(lambda: editor()["status"].split(" · ")[-1] == "i", "Vim did not enter insert mode")
        (control / "start").touch()
        wait_for((control / "preedit").exists, "the input method did not send Vim preedit")
        wait_for(lambda: driver.execute("""
            const preedit = document.querySelector('#vim9-preedit');
            return document.activeElement.id === 'vim9-input' && !preedit.hidden && preedit.textContent === 'ni';
        """), "the native Vim9 input did not display the Wayland preedit")
        (control / "commit").touch()
        wait_for((control / "committed").exists, "the input method did not send Vim commit")
        wait_for(lambda: driver.execute("return document.querySelector('#vim9-preedit').hidden;"),
                 "Vim preedit did not clear after commit")
        assert ime.wait(timeout=5) == 0
        trace = (root / "webdriver.log").read_text(errors="replace")
        preedit = IME_PREEDIT.search(trace)
        assert preedit, "WebKit did not receive the native Wayland Vim9 preedit"
        commits = re.findall(rf'{re.escape(preedit[1])}\.commit_string\("([^"]*)"\)', trace[preedit.end():])
        assert commits == ["你"], commits
        keyboard("-k", "Escape")
        command(":w")
        first_edit = "你" + original
        wait_for(lambda: saved_text_is(first_edit),
                 "native Vim did not save exactly one composed character")

        source_fixture("disconnect-vim",
            "let sid = getscriptinfo({'name': 'vim9-ide-bridge.vim'})[0].sid\n"
            "call ch_close(getscriptinfo({'sid': sid})[0].variables.bridge)\n")

        def automatic_fallback():
            view = editor()
            return view["source"] == "terminal" and not view["guiPainted"] and not view["manual"] and not view["save"]

        wait_for(automatic_fallback, "disconnecting the bridge did not expose the live Vim terminal")
        assert identity("vim-identity-after") == original_identity, "the live fallback replaced the Vim PTY"
        driver.type("#vim9-input", "GoAETHER_VIM9_AFTER_BRIDGE_LOSS\ue00c:wq\ue007")
        wait_for(lambda: saved_text_is(first_edit + "AETHER_VIM9_AFTER_BRIDGE_LOSS\n"),
                 "the original Vim PTY did not save the edit after its bridge closed")
        wait_for(lambda: editor()["release"], "Vim exit did not drain its terminal")
        assert fixtures["birth"](original_identity[0]) is None, "the exited Vim process was not reaped"
        driver.type("#vim9-release", "\ue007")
        wait_for(lambda: driver.execute("return document.querySelector('#vim9-viewport').hidden;"),
                 "releasing the drained Vim terminal did not clear its workbench")
    except Exception:
        print("Vim9 editor state:", editor(), flush=True)
        raise
    return {"case_id": "PRODUCT.VIM.001.NATIVE.001", "result": "passed",
            "native_chooser_and_buffer_painted": True, "exact_wayland_ime_commit": True,
            "automatic_bridge_loss_fallback": True, "same_vim_pid_and_pty": True,
            "saved_from_fallback_and_reaped": True}

def exercise_command_search(driver, fixtures, root, control, ime, keyboard):
    """Keep candidate text out of a broad command search and navigate on commit."""
    wait = fixtures["wait_for"]
    query = "#command-block-query"
    tool = root / "search-output.py"
    tool.write_text("from pathlib import Path\n"
                    "for i in range(1200): print(f'{i:04} ampneedle 你 中文')\n"
                    "(Path.home() / 'output-written').touch()\n")

    def ready():
        return driver.execute("return !document.querySelector('#workflows').disabled;")

    driver.type("#open-integrated", "\ue007")
    wait(ready, "integrated shell did not reach the prompt")
    driver.type("#input", f"/usr/bin/python3 -I {shlex.quote(str(tool))}")
    driver.type("#send", "\ue007")
    wait(lambda: (root / "HOME/output-written").is_file() and ready(), "fixture did not finish")
    driver.execute("document.querySelector('#ime-input').focus()")
    keyboard("-M", "ctrl", "-M", "shift", "-k", "g", "-m", "shift", "-m", "ctrl")
    wait(lambda: driver.execute("return document.activeElement.id === 'command-block-query'"),
         "command search did not get focus")
    driver.type(query, "ampneedle ")
    wait(lambda: driver.execute("return document.querySelector('#command-block-matches').childElementCount === 500"),
         "missing broad search results")
    # Hold the native response intact so the real keys deterministically
    # arrive during the scan. Count only trusted keyboard and IME events.
    driver.execute("""
        const q = document.getElementById('command-block-query'), original = window.fetch;
        const p = window.commandIme = {started:false, committed:false, scans:0, keys:0, original};
        q.addEventListener('compositionstart', event => { if(event.isTrusted) p.started = true; });
        q.addEventListener('compositionend', event => { if(event.isTrusted) p.committed = true; });
        q.addEventListener('keydown', event => {
            if(event.isTrusted && ['ArrowDown','F3'].includes(event.key)) p.keys++;
        });
        window.fetch = async (...args) => {
            const request = original.apply(window,args);
            if (!String(args[0]).endsWith('/search_local_blocks')) return request;
            p.scans++;
            const reply = await request;
            await new Promise(resolve => {p.release = resolve;});
            return reply;
        };
    """)
    (control / "start").touch()
    wait(lambda: driver.execute("""
        return window.commandIme.started && document.activeElement.value === 'ampneedle ni' &&
            !document.querySelector('#command-block-matches').childElementCount;
    """), "candidate text did not retire the old results")
    assert driver.execute("return window.commandIme.scans === 0"), "preedit ran a search"
    (control / "commit").touch()
    wait(lambda: driver.execute("""
        return window.commandIme.committed && !!window.commandIme.release &&
            document.activeElement.value === 'ampneedle 你';
    """), "committed query did not start its native search")
    driver.type(query, "\ue015\ue015\ue033")
    assert driver.execute("""
        const p = window.commandIme;
        window.fetch = p.original;
        p.release();
        return p.keys === 3 && p.scans === 1;
    """), "expected three real navigation steps and one committed scan"
    wait(lambda: driver.execute("""
        const output = document.querySelector('#command-block-list details[open] textarea[data-search-hit]');
        return document.activeElement.id === 'command-block-query' &&
            document.querySelector('#command-block-search-status').textContent.startsWith('Match 3 of 500.') &&
            output?.value.slice(output.selectionStart,output.selectionEnd) === 'ampneedle 你';
    """), "navigation did not select the committed occurrence while keeping query focus")
    assert ime.wait(timeout=5) == 0
    driver.type(query, "\ue00c")
    driver.close_terminal()
    return {"case_id": "PRODUCT.COMMAND.SEARCH.IME", "result": "passed",
            "preedit_scans": 0, "committed_scans": 1, "trusted_steps": 3, "selected_match": 3}


def exercise_command_history(driver, fixtures, root, control, ime, keyboard):
    """Finish a real catalog read during IME composition without stealing focus."""
    wait = fixtures["wait_for"]
    query = "#command-history-query"
    history = root / "XDG_STATE_HOME/aether/history.jsonl"
    history.parent.mkdir(mode=0o700, exist_ok=True)
    with history.open("x", encoding="utf-8") as file:
        history.chmod(0o600)
        for index, text in enumerate(["你 first", "ni", "你 second"]):
            file.write(json.dumps({"command": f"echo {text}", "cwd": f"/tmp/record-{index}",
                                   "exit_code": 0, "end_time_ms": 1700000000000 + index}) + "\n")
    driver.type("#open-integrated", "\ue007")
    wait(lambda: driver.execute("return !document.querySelector('#workflows').disabled"),
         "integrated shell did not reach the prompt")
    driver.execute("""
        const q = document.getElementById('command-history-query'), original = window.fetch;
        const p = window.historyIme = {started:false, committed:false, reads:0, steps:0, inserts:0};
        q.addEventListener('compositionstart', event => { if(event.isTrusted) p.started = true; });
        q.addEventListener('compositionend', event => { if(event.isTrusted) p.committed = true; });
        q.addEventListener('keydown', event => {
            if(event.isTrusted && ['ArrowDown','F4'].includes(event.key)) p.steps++;
        });
        window.fetch = async (...args) => {
            const request = original.apply(window,args);
            if (String(args[0]).endsWith('/insert_command_history')) p.inserts++;
            if (!String(args[0]).endsWith('/read_command_history')) return request;
            p.reads++;
            const reply = await request;
            await new Promise(resolve => {p.release = resolve;});
            return reply;
        };
        document.querySelector('#ime-input').focus();
    """)
    keyboard("-M", "ctrl", "-M", "shift", "-k", "h", "-m", "shift", "-m", "ctrl")
    wait(lambda: driver.execute("""
        return document.activeElement.id === 'command-history-query' && !!window.historyIme.release;
    """), "missing history query or native reply")
    driver.type(query, "\ue015\ue015\ue034")
    assert driver.execute("return window.historyIme.steps === 3"), "pending navigation did not reach the query"
    (control / "start").touch()
    wait(lambda: driver.execute("""
        return window.historyIme.started && document.activeElement.value === 'ni';
    """), "history did not display the real candidate")
    driver.execute("window.historyIme.release()")
    wait(lambda: driver.execute("""
        const list = document.getElementById('command-history-results');
        return document.querySelector('#command-history-cwd optgroup')?.children.length === 3 &&
            document.activeElement.value === 'ni' && list.getAttribute('aria-busy') === 'true' &&
            !list.childElementCount && document.getElementById('command-history-preview').hidden;
    """), "history became actionable during preedit")
    (control / "commit").touch()
    wait(lambda: driver.execute("""
        const p = window.historyIme, q = document.getElementById('command-history-query');
        const list = document.getElementById('command-history-results');
        return p.committed && p.reads === 1 && !p.inserts && document.activeElement === q &&
            q.value === '你' && list.getAttribute('aria-busy') === 'false' &&
            list.childElementCount === 2 && document.getElementById('command-history-preview').hidden;
    """), "committed query did not cancel the old navigation")
    assert ime.wait(timeout=5) == 0
    driver.type(query, "\ue015\ue015\ue034")
    wait(lambda: driver.execute("""
        return document.activeElement.id === 'command-history-detail' &&
            document.getElementById('command-history-text').textContent === 'echo 你 first' &&
            !window.historyIme.inserts && !document.getElementById('input').value;
    """), "fresh keys did not preview the second committed match")
    driver.type("#command-history-close", "\ue007")
    driver.close_terminal()
    return {"case_id": "PRODUCT.COMMAND.HISTORY.IME", "result": "passed",
            "catalog_reads": 1, "cancelled_steps": 3, "committed_matches": 2, "insertions": 0}


def run(args):
    fixtures = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
    wait_for = fixtures["wait_for"]
    binary = args.binary.resolve(strict=True)
    ime_client = args.ime_client.resolve(strict=True) if args.ime_client else None
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=False)
    webdriver = shutil.which("WebKitWebDriver")
    if not webdriver:
        raise RuntimeError("WebKitWebDriver is required")
    env = {name: os.environ[name] for name in ("PATH", "DBUS_SESSION_BUS_ADDRESS") if name in os.environ}
    env.update(
        GDK_BACKEND="wayland",
        GTK_IM_MODULE="wayland",
        LC_ALL="C.UTF-8",
        LIBGL_ALWAYS_SOFTWARE="1",
        AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", TAURI_WEBVIEW_AUTOMATION="true",
    )
    for name in ("XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "HOME"):
        directory = root / name
        directory.mkdir(mode=0o700)
        env[name] = str(directory)
    if args.jsh:
        fixture_bin = root / "bin"
        fixture_bin.mkdir()
        (fixture_bin / "jsh").symlink_to(args.jsh.resolve(strict=True))
        env["PATH"] = str(fixture_bin) + ":" + env["PATH"]
        fixtures["prepare_workflows"](root, env)
        if args.eva_work_card:
            card_fixture = runpy.run_path(str(Path(__file__).with_name("test-x11-companion.py")))
            card_fixture["prepare_work_card_fixture"](fixture_bin)
    if args.output_review:
        downloads = root / "Downloads"
        downloads.mkdir()
        (Path(env["XDG_CONFIG_HOME"]) / "user-dirs.dirs").write_text(
            f"XDG_DOWNLOAD_DIR={json.dumps(str(downloads))}\n")
    config = root / "sway.conf"
    resolution = "2160x1620" if args.eva_work_card else "1440x1100"
    output_config = (f"output X11-1 resolution {resolution} position 0 0 scale 1\n"
                     f"output X11-2 resolution {resolution} position 2160 0 scale {args.scale}\n"
                     if args.eva_two_outputs else f"output * resolution {resolution} scale {args.scale}\n")
    config.write_text(f"xwayland disable\n{output_config}seat seat0 fallback true\nfocus_follows_mouse no\n")
    with contextlib.ExitStack() as cleanup:
        runtime = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="aether-ime-", dir="/tmp")))
        env["XDG_RUNTIME_DIR"] = str(runtime)
        compositor_env = dict(env, WLR_BACKENDS="headless", WLR_RENDERER="pixman", WLR_LIBINPUT_NO_DEVICES="1")
        if args.companion_daemon:
            if not os.environ.get("DISPLAY") or not os.environ.get("XAUTHORITY"):
                raise RuntimeError("run the Eva journey with xvfb-run for the private Sway output")
            # The wlroots headless backend can omit wp_presentation receipts.
            # Only Sway uses X11 output. Aether stays on native Wayland.
            compositor_env.update(WLR_BACKENDS="x11", DISPLAY=os.environ["DISPLAY"],
                                  XAUTHORITY=os.environ["XAUTHORITY"], WAYLAND_DEBUG="server")
            if args.eva_two_outputs:
                compositor_env["WLR_X11_OUTPUTS"] = "2"
        if args.compositor_libraries:
            compositor_env["LD_LIBRARY_PATH"] = str(args.compositor_libraries.resolve(strict=True))

        def spawn(command, name, environment=env, *, stdin=subprocess.DEVNULL):
            with (root / name).open("wb") as log:
                process = subprocess.Popen(command, cwd=root, env=environment, stdin=stdin,
                                           stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(fixtures["stop_driver"], process)
            return process

        sway = spawn([args.sway, "--unsupported-gpu", "-c", config], "sway.log", compositor_env)

        def wayland_display():
            if sway.poll() is not None:
                raise RuntimeError((root / "sway.log").read_text(errors="replace"))
            return next((entry.name for entry in runtime.glob("wayland-*") if entry.is_socket()), None)

        env["WAYLAND_DISPLAY"] = wait_for(wayland_display, "Sway headless output did not start")
        swaymsg = Path(args.sway).with_name("swaymsg")

        def compositor_ready():
            if sway.poll() is not None:
                raise RuntimeError((root / "sway.log").read_text(errors="replace"))
            ipc = next((entry for entry in runtime.glob("sway-ipc.*.sock") if entry.is_socket()), None)
            if ipc is None:
                return None
            try:
                subprocess.check_output([swaymsg, "-s", str(ipc), "-t", "get_version"],
                                        env=compositor_env, timeout=1)
            except (OSError, subprocess.SubprocessError):
                return None
            return ipc

        compositor_ipc = wait_for(compositor_ready, "private Sway IPC did not become ready")

        def compositor(*arguments):
            return json.loads(subprocess.check_output([swaymsg, "-s", str(compositor_ipc), *arguments],
                                                      env=compositor_env, timeout=5))

        def keyboard_count():
            return sum(device.get("type") == "keyboard" for device in compositor("-t", "get_inputs"))

        held_keyboard = None
        if not args.eva_work_card:
            keyboards_before = keyboard_count()
            if args.three_shells_preview:
                # WebKitGTK translates WebDriver chords through the seat keymap.
                # wtype's F24-only map makes even PageDown "Unidentified".
                # Keep the fixture's complete map attached for the entire journey.
                keymap = root / "seat.xkb"
                keymap.write_text("""xkb_keymap {
                    xkb_keycodes { include "evdev+aliases(qwerty)" };
                    xkb_types { include "complete" };
                    xkb_compatibility { include "complete" };
                    xkb_symbols { include "pc+us+inet(evdev)" };
                };\n""")
                keyboard_client = ime_client.with_name("native-keyboard")
                held_keyboard = spawn([keyboard_client, "--stream", keymap], "seat.log", stdin=subprocess.PIPE)
                cleanup.callback(held_keyboard.stdin.close)
                # Establish the seat with an F24 press and release before any app owns focus.
                held_keyboard.stdin.write(b"194 1\n194 0\n")
                held_keyboard.stdin.flush()
            else:
                held_keyboard = spawn([args.wtype, "-k", "F24", "-s", "600000"], "seat.log")

        def keyboard_ready():
            if held_keyboard.poll() is not None:
                raise RuntimeError("held virtual keyboard exited: " + (root / "seat.log").read_text(errors="replace"))
            if args.three_shells_preview and (root / "seat.log").read_bytes().splitlines().count(b"ok") < 2:
                return False
            return keyboard_count() > keyboards_before

        if held_keyboard:
            wait_for(keyboard_ready, "private virtual keyboard did not attach")

        def keyboard(*arguments):
            if held_keyboard.poll() is not None:
                raise RuntimeError("held virtual keyboard exited: " + (root / "seat.log").read_text(errors="replace"))
            # Each wtype invocation installs a new keymap. Let the focused
            # WebKit client receive it before emitting the first actual key.
            subprocess.run([args.wtype, "-s", "100", *arguments], env=env, check=True, timeout=5)
        if args.companion_daemon:
            profile = root / "eva-profile"
            profile.mkdir(mode=0o700)
            eva_socket = runtime / "eva.sock"
            env.update(EVA_COMPANION_MODE="shared", EVA_COMPANION_SOCKET=str(eva_socket),
                       XDG_SESSION_ID="aether-native-qa", NO_AT_BRIDGE="0")
            env["AT_SPI_BUS_ADDRESS"] = os.environ["AT_SPI_BUS_ADDRESS"] = fixtures["private_accessibility_address"]()
            daemon = args.companion_daemon.resolve(strict=True)
            process = spawn([daemon, profile], "eva.log")

            def eva_ready():
                if process.poll() is not None:
                    raise RuntimeError((root / "eva.log").read_text(errors="replace"))
                return eva_socket.is_socket()

            wait_for(eva_ready, "the private Eva daemon did not listen")
        if args.vim9:
            env["AT_SPI_BUS_ADDRESS"] = os.environ["AT_SPI_BUS_ADDRESS"] = fixtures["private_accessibility_address"]()
            env["NO_AT_BRIDGE"] = "0"
        control = root / "control"
        ime = None
        if ime_client:
            control.mkdir()
            ime = spawn([ime_client, control], "ime.log")
            wait_for((control / "connected").exists, "input-method-v2 did not connect")
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        driver_process = spawn([webdriver, "--host=127.0.0.1", f"--port={port}"], "webdriver.log",
                               dict(env, WAYLAND_DEBUG="client"))
        driver = fixtures["Driver"](port)

        def driver_ready():
            if driver_process.poll() is not None:
                raise RuntimeError("Wayland WebKitWebDriver exited")
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        wait_for(driver_ready, "Wayland WebKitWebDriver did not listen")
        if args.eva_two_outputs:
            outputs = {output["name"]: output["scale"] for output in compositor("-t", "get_outputs") if output["active"]}
            assert outputs == {"X11-1": 1, "X11-2": args.scale}, outputs
            assert compositor("focus output X11-1")[0]["success"]
        driver.open(binary)
        cleanup.callback(driver.close)
        wait_for(lambda: fixtures["opened_page"](driver), "embedded Aether page did not load")
        if args.command_search or args.command_history:
            exercise = exercise_command_search if args.command_search else exercise_command_history
            result = exercise(driver, fixtures, root, control, ime, keyboard)
            result.update(backend="wayland", binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest())
            (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
            return
        if args.eva_work_card:
            def resize_window(width):
                replies = compositor(f'[title="^Aether$"] floating enable, resize set {width} 720')
                assert replies and all(reply["success"] for reply in replies), replies

            output_scales = [output["scale"] for output in compositor("-t", "get_outputs") if output["active"]]
            assert args.scale in output_scales, output_scales
            result = card_fixture["exercise_work_card"](
                driver, fixtures, resize_window,
                body_ready=(lambda: active_eva_body(profile)) if args.eva_two_outputs else None)
            if args.eva_two_outputs:
                result.update(exercise_eva_outputs(driver, fixtures, compositor, root, args.scale))
            native_presentations = native_surface_presentations(root / "sway.log")
            assert native_presentations > 0, "The native Wayland surface did not produce a presentation receipt"
            result.update(backend="wayland", compositor="sway", compositor_scale=args.scale,
                          presentation_protocol="wp_presentation", presented_surface_commits=native_presentations,
                          binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                          daemon_sha256=hashlib.sha256(daemon.read_bytes()).hexdigest())
            (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
            return
        if args.three_shells_preview:
            fixtures["exercise_three_shells"](driver, root, "wayland", binary,
                                               data_home=Path(env["XDG_DATA_HOME"]))
            return
        swaymsg = Path(args.sway).with_name("swaymsg")
        if args.companion_daemon:
            compositor_ipc = wait_for(lambda: next(runtime.glob("sway-ipc.*.sock"), None), "no private compositor IPC")

            def close_window(process):
                subprocess.run([swaymsg, "-s", str(compositor_ipc), f"[pid={process}] kill"],
                               env=compositor_env, check=True, capture_output=True, timeout=5)

            def window_closed(process):
                tree = json.loads(subprocess.check_output(
                    [swaymsg, "-s", str(compositor_ipc), "-t", "get_tree", "-r"],
                    env=compositor_env, timeout=5))
                def contains_original(node):
                    return node.get("pid") == process or any(contains_original(child) for child in
                        node.get("nodes", []) + node.get("floating_nodes", []))
                return not contains_original(tree)

            result = exercise_companion(driver, fixtures, profile, close_window, window_closed=window_closed)
            presentations = native_surface_presentations(root / "sway.log")
            assert presentations >= 3, "Sway did not present the probe, body, and clearance on the same surface"
            result.update(backend="wayland", compositor_output="x11", presentation_protocol="wp_presentation",
                          binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                          daemon_sha256=hashlib.sha256(daemon.read_bytes()).hexdigest(),
                          presented_surface_commits=presentations)
            (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
            return
        if args.vim9:
            result = exercise_vim9(driver, fixtures, root, control, ime, keyboard, compositor)
            result.update(backend="wayland", binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest())
            (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
            return
        if args.output_review:
            wl_paste = Path(args.wtype).with_name("wl-paste")

            def read_clipboard():
                payload = subprocess.check_output([wl_paste, "--no-newline", "--type", "text"],
                                                  env=env, timeout=5)
                # WebKit's Wayland plain-text clipboard uses CRLF.
                return payload.replace(b"\r\n", b"\n")

            fixtures["exercise_command_blocks"](driver, root, output_review=True,
                                                read_clipboard=read_clipboard, data_home=Path(env["XDG_DATA_HOME"]))
            # A success receipt must be backed by both downloads of the same
            # frozen review, even if a future fixture bypasses the export step.
            files = [path for directory in (root, root / "Downloads") for path in directory.glob("aether-output-*")
                     if path.suffix in (".json", ".md") and path.is_file() and path.stat().st_size]
            if len({path.stem for path in files}) != 1 or sorted(path.suffix for path in files) != [".json", ".md"]:
                raise AssertionError("missing paired JSON and Markdown review downloads")
            result = {"case_id": "PRODUCT.REVIEW.001.NATIVE.001", "result": "passed",
                      "download_sha256": {file.suffix[1:]: hashlib.sha256(file.read_bytes()).hexdigest() for file in files},
                      "backend": "wayland", "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest()}
            (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
            print(json.dumps(result), flush=True)
            return
        driver.click("#open")
        wait_for(lambda: driver.execute(fixtures["READ"])["transport"] == "channel",
                 "the normal local output Channel did not attach")

        def capture(path):
            driver.type("#input", "stty raw -echo; exec cat > " + shlex.quote(str(path)))
            driver.click("#send")
            wait_for(path.exists, "owned PTY did not start the raw capture")

        def focus_ime():
            driver.click("#reveal-cursor")
            fixtures["click_visible_terminal"](driver)
            wait_for(lambda: driver.execute("return document.activeElement.id === 'ime-input';"),
                     "the real IME input did not receive focus")
            # Let the native WebKit view present the textarea's cursor after
            # the focus moves from the command field to the terminal.
            assert driver.command("POST", "/execute/async", {"args": [], "script": """
                const finish = arguments[0];
                requestAnimationFrame(() => requestAnimationFrame(() =>
                    finish(document.activeElement.id === 'ime-input')));
            """}), "IME input lost focus before its caret was rendered"

        receipt = root / "pty-receipt"
        capture(receipt)
        focus_ime()

        (control / "start").touch()
        wait_for((control / "preedit").exists, "compositor did not deliver preedit")
        trace_path = root / "webdriver.log"
        preedit = wait_for(lambda: IME_PREEDIT.search(trace_path.read_text(errors="replace")),
                           "the Wayland WebView did not receive preedit")
        anchor = wait_for(lambda: driver.execute("""
            const layer = document.querySelector('#terminal-preedit');
            const rect = layer.getBoundingClientRect();
            return layer.textContent === 'ni' && !layer.hidden &&
              rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
              ? {position:[rect.left, rect.top], viewport:[innerWidth,innerHeight],
                 input:document.querySelector('#ime-input').getBoundingClientRect().toJSON(),
                 canvas:document.querySelector('main canvas').getBoundingClientRect().toJSON(), scroll:[scrollX,scrollY]} : null;
        """), "preedit did not paint by the visible terminal cursor")
        context = preedit[1]
        rectangle_pattern = re.compile(re.escape(context) + r"\.set_cursor_rectangle\((-?\d+), (-?\d+), (\d+), (\d+)\)")

        def caret_rectangle():
            matches = rectangle_pattern.findall(trace_path.read_text(errors="replace"), preedit.start())
            if matches:
                x, y, width, height = map(int, matches[-1])
                left, top = anchor["position"]
                if width > 0 and height > 0 and abs(x - left) <= 24 and abs(y - top) <= 6:
                    return [x, y, width, height]
            return None

        cursor = wait_for(caret_rectangle, f"Wayland IME cursor rectangle did not follow the terminal caret: {anchor}")
        assert receipt.read_bytes() == b"", "preedit reached the PTY before commit"
        (control / "commit").touch()
        wait_for((control / "committed").exists, "compositor did not send commit")
        expected = "你".encode()
        wait_for(lambda: receipt.stat().st_size >= len(expected), "committed text did not reach the PTY")
        time.sleep(0.25)
        assert receipt.read_bytes() == expected, receipt.read_bytes().hex()
        wait_for(lambda: driver.execute("return document.querySelector('#terminal-preedit').hidden;"),
                 "committed preedit did not clear")
        trace = trace_path.read_text(errors="replace")
        assert f'{context}.commit_string("你")' in trace[preedit.end():]
        assert ime.wait(timeout=5) == 0

        left = driver.execute(fixtures["READ"])["current_tab"]
        driver.click("#new-local-tab")

        def right_tab():
            state = driver.execute(fixtures["READ"])
            return state["current_tab"] if state["current_tab"] != left and state["writable"] else None

        right = wait_for(right_tab, "a second real PTY did not activate")
        other_receipt = root / "second-pty-receipt"
        capture(other_receipt)

        def verify_cancellation(phase, expected_right):
            # Both files are private raw-mode test fixtures. Report the actual
            # destination and bytes if a stale preedit reaches either shell.
            actual = (receipt.read_bytes(), other_receipt.read_bytes())
            assert actual == (expected, expected_right), {
                "phase": phase,
                "left_length": len(actual[0]),
                "right_length": len(actual[1]),
                "left_prefix_hex": actual[0][:24].hex(),
                "right_prefix_hex": actual[1][:24].hex(),
            }

        verify_cancellation("before-switch", b"")
        fixtures["click_tab"](driver, left)
        focus_ime()
        abandoned = root / "abandoned-composition"
        abandoned.mkdir()
        abandoned_ime = spawn([ime_client, abandoned], "abandoned-ime.log")
        wait_for((abandoned / "connected").exists, "second input-method client did not attach")
        (abandoned / "start").touch()
        wait_for(lambda: driver.execute("return document.querySelector('#terminal-preedit').textContent === 'ni';"),
                 "cannot begin composition before switching tab")
        fixtures["click_tab"](driver, right)
        wait_for(lambda: driver.execute("return document.querySelector('#terminal-preedit').hidden;"),
                 "changing the shell view did not clear its composition")
        verify_cancellation("after-switch", b"")
        fixtures["stop_driver"](abandoned_ime)
        focus_ime()
        keyboard("z")
        wait_for(lambda: other_receipt.read_bytes() == b"z", "fresh input did not reach the selected second PTY")
        assert receipt.read_bytes() == expected

        compositor_socket = wait_for(
            lambda: next((entry for entry in runtime.glob("sway-ipc.*.sock") if entry.is_socket()), None),
            "private compositor control socket did not start")
        swaymsg = Path(args.sway).with_name("swaymsg")

        def control_compositor(*arguments):
            return json.loads(subprocess.check_output([swaymsg, "-s", compositor_socket, *arguments],
                                                      env=compositor_env, timeout=5))

        original_workspace, = (entry["name"] for entry in control_compositor("-t", "get_workspaces")
                               if entry["focused"])
        blurred = root / "blurred-composition"
        blurred.mkdir()
        blurred_ime = spawn([ime_client, blurred], "blurred-ime.log")
        wait_for((blurred / "connected").exists, "window-blur input method did not attach")
        (blurred / "start").touch()
        wait_for(lambda: driver.execute("return document.querySelector('#terminal-preedit').textContent === 'ni';"),
                 "cannot begin composition before losing window focus")
        assert control_compositor("workspace", "ime-window-unfocused")[0]["success"]
        wait_for(lambda: driver.execute("return document.querySelector('#terminal-preedit').hidden;"),
                 "Wayland window focus loss did not clear preedit")
        verify_cancellation("after-blur", b"z")
        fixtures["stop_driver"](blurred_ime)
        assert control_compositor("workspace", shlex.quote(original_workspace))[0]["success"]
        focus_ime()
        keyboard("w")
        wait_for(lambda: other_receipt.read_bytes() == b"zw", "returning to the window changed PTY input")
        assert receipt.read_bytes() == expected

        digest = hashlib.sha256(binary.read_bytes()).hexdigest()
        result = dict(binary_sha256=digest, backend="wayland", transport="channel",
                      preedit_bytes=0, committed_hex=expected.hex(),
                      preedit_geometry=anchor, cursor_rectangle=cursor, pane_switch_cancelled_preedit=True,
                      window_blur_cancelled_preedit=True)
        if args.jsh:
            driver.close_terminal()
            wait_for(lambda: driver.execute(fixtures["READ"])["status"].startswith("Terminal closed"),
                     "second raw capture did not close")
            fixtures["click_tab"](driver, left)
            driver.close_terminal()
            wait_for(lambda: fixtures["opened_page"](driver), "first raw capture did not close")
            driver.click("#open-integrated")
            wait_for(lambda: not driver.execute("return document.querySelector('#terminal-chat-toggle').disabled;"),
                     "the native jsh view did not attach")
            driver.click("#terminal-chat-toggle")
            wait_for(lambda: driver.execute("""
                return document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
                       !document.querySelector('#terminal-chat-send').disabled;
            """), "Chat did not dock the integrated shell prompt")
            focus_ime()
            driver.type("#ime-input", "printf '%s' A")
            chat_control = root / "chat-composition"
            chat_control.mkdir()
            chat_ime = spawn([ime_client, chat_control], "chat-ime.log")
            wait_for((chat_control / "connected").exists, "Chat input method did not connect")
            (chat_control / "start").touch()
            wait_for(lambda: driver.execute("""
                return document.querySelector('#terminal-preedit').textContent === 'ni' &&
                       document.querySelector('#terminal-chat-send').disabled &&
                       !document.querySelector('#command-block-list details');
            """), "Chat's live composer did not display native preedit and suspend Send")
            (chat_control / "commit").touch()
            wait_for((chat_control / "committed").exists, "Chat input method did not send commit")
            wait_for(lambda: driver.execute("""
                return document.querySelector('#terminal-preedit').hidden &&
                       !document.querySelector('#terminal-chat-send').disabled;
            """), "Chat's pending composition did not settle")
            assert chat_ime.wait(timeout=5) == 0
            chat_receipt = root / "chat-pty-receipt"
            driver.type("#ime-input", " >> " + shlex.quote(str(chat_receipt)))
            driver.click("#terminal-chat-send")
            wait_for(lambda: chat_receipt.is_file() and chat_receipt.read_bytes() == b"A" + expected,
                     "Chat did not send the composed shell line exactly once")
            assert wait_for(lambda: driver.execute("""
                return Array.from(document.querySelectorAll('#command-block-list details code'), code => code.textContent)
                    .filter(text => text.startsWith("printf '%s' A"));
            """), "Chat did not show the completed command") == ["printf '%s' A你 >> " + str(chat_receipt)]
            result["terminal_chat_ime_commit_preserved_and_sent_once"] = True
            driver.close_terminal()
            wait_for(lambda: fixtures["opened_page"](driver), "the integrated Chat shell did not close")
            def search_shortcut(reverse):
                # The native seat delivers the complete modifier chord. In
                # this IME session WebDriver can release Shift without ever
                # dispatching its keydown or F3 to the focused WebKit page.
                if reverse:
                    keyboard("-M", "shift", "-k", "F3", "-m", "shift")
                else:
                    keyboard("-k", "F3")

            result.update(fixtures["exercise_terminal_workflows"](driver, root, search_shortcut=search_shortcut))
            fixtures["exercise_restart"](driver, root, binary, integrated=True)
            result["native_restart_restores_jsh_terminal_chat_and_workflows"] = True
        (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ime-client", type=Path)
    parser.add_argument("--jsh", type=Path, help="installed jsh for Terminal Chat and workflows")
    journey = parser.add_mutually_exclusive_group()
    journey.add_argument("--companion-daemon", type=Path, help="run the private native Eva journey")
    journey.add_argument("--vim9", action="store_true", help="run the real Vim9 Wayland composition and bridge-loss journey")
    journey.add_argument("--output-review", action="store_true", help="verify the frozen output review and downloaded source")
    journey.add_argument("--command-search", action="store_true", help="verify composed search text and pending navigation")
    journey.add_argument("--command-history", action="store_true", help="finish a history read during native composition")
    journey.add_argument("--three-shells-preview", action="store_true",
                         help="run the three-pane journey with native-keyboard installed beside the IME client")
    parser.add_argument("--sway", default="sway")
    parser.add_argument("--wtype", default="wtype")
    parser.add_argument("--compositor-libraries", type=Path)
    parser.add_argument("--eva-work-card", action="store_true", help="verify the Eva work card at a native Wayland output scale")
    parser.add_argument("--eva-two-outputs", action="store_true", help="move the native work card between distinct Sway outputs")
    parser.add_argument("--scale", type=float, choices=(1., 1.5, 2.), default=1.)
    args = parser.parse_args()
    if args.companion_daemon and not args.jsh:
        parser.error("--companion-daemon requires the real --jsh fixture")
    if args.output_review and not args.jsh:
        parser.error("--output-review requires the real --jsh fixture")
    if args.command_search and not args.jsh:
        parser.error("--command-search requires the real --jsh fixture")
    if args.command_history and not args.jsh:
        parser.error("--command-history requires the real --jsh fixture")
    if args.eva_work_card and not args.companion_daemon:
        parser.error("--eva-work-card requires --companion-daemon")
    if args.eva_two_outputs and (not args.eva_work_card or args.scale == 1):
        parser.error("--eva-two-outputs requires --eva-work-card and a second scale")
    if not args.eva_work_card and args.ime_client is None:
        parser.error("--ime-client is required for this journey")
    run(args)
