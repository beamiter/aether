#!/usr/bin/env python3
r"""Exercise the default Aether workbench from its Cargo build tree in authenticated Xvfb.

    xvfb-run -a -s '-screen 0 1600x1080x24' dbus-run-session -- \
      python3 scripts/test-workbench-webkit.py target/debug/tauri-terminal-lab --jsh "$(command -v jsh)"

All input uses WebDriver actions. The sibling terminal helper must be built.
Both profiles, the CLI and transport stubs, the session host and unsent drafts are private to the run.
Shell Agent and Chat use a loopback provider with controlled responses and no API credentials.
"""
import argparse
import contextlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
import runpy
import shutil
import signal
import socket
import subprocess
import tempfile
import threading

NATIVE = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
wait_for = NATIVE["wait_for"]
ENTER = "\ue007"


def check(driver, expression, message, *args):
    """Wait for UI state without driving the application through its IPC or DOM."""
    try:
        return wait_for(lambda: driver.execute("return (" + expression + ")", args), message)
    except AssertionError as error:
        state = driver.execute("""
            const get = id => document.getElementById(id);
            const input = get('ime-input').getBoundingClientRect();
            return {focus: document.activeElement.id, mode: get('active-pane').dataset.presentation,
                    surface: get('active-pane').dataset.chatSurface, tool: get('terminal-tools').dataset.center,
                    grid: get('terminal-size').textContent, target: [get('cols').value, get('rows').value],
                    remote: [get('remote-hosts')?.open, get('remote-host-status')?.textContent,
                             get('workspace-group-tab-list').childElementCount, get('terminal-close-review').open],
                    agent: [get('shell-agent')?.open, get('shell-agent-status')?.textContent,
                            get('shell-agent-review')?.hidden, get('shell-agent-retry')?.disabled],
                    ime: [input.x, input.y, input.width, input.height], window: [innerWidth, innerHeight],
                    cards: Array.from(document.querySelectorAll('.command-block'), card =>
                        [card.dataset.sequence, card.querySelector('[aria-label="Command output"]')?.tagName]),
                    rows: get('library-rows').childElementCount, history: get('command-history-status').textContent,
                    localDirectory: !get('command-history-here').disabled, chat: get('chat-status').textContent,
                    chatJob: [get('chat-job-status').textContent, get('chat-cancel').disabled,
                              get('library-running').textContent, get('library-rows').querySelector('[aria-current]')?.title],
                    workflow: [get('workflow-status').textContent, get('workflow-origin')?.textContent,
                               get('workflow-insert').getBoundingClientRect().bottom]};
        """)
        raise AssertionError(f"{message} {state}") from error


def rows(driver, count):
    check(driver, """
        document.querySelector('#workspace-library').getAttribute('aria-busy') === 'false' &&
        document.querySelectorAll('#library-rows .library-open').length === arguments[0]
    """, f"sidebar did not settle on {count} conversations", count)


def back(driver):
    driver.click("#center-back")
    check(driver, """
        !document.querySelector('#terminal-tools').open &&
        !document.querySelector('#terminal-panes').inert && document.activeElement.id === 'ime-input'
    """, "return to Terminal did not restore keyboard ownership")


def new_session(driver, kind):
    driver.click("#workspace-new > summary")
    driver.click(f'#workspace-new [data-new="{kind}"]')


def palette(driver, query):
    driver.click("#command-palette-open")
    driver.type("#command-palette-query", query + ENTER)
    check(driver, "!document.querySelector('#command-palette').open", "palette action unavailable " + query)


def exercise_commands(driver):
    # Native keyboard input must still work when returning from the palette,
    # the clear confirmation, a tab context menu and a detached tool.
    palette(driver, "@result-4")
    check(driver, """
        document.activeElement.id === 'command-history-query' && document.activeElement.value === 'result-4'
    """, "palette did not route the exact history query")
    check(driver, """
        document.querySelectorAll('#command-history-results button').length === 1 &&
        !document.querySelector('#command-history-here').disabled
    """, "the latest command and working directory were not available")
    driver.type("#command-history-query", "\ue009dou\ue000")
    check(driver, """
        document.querySelector('#command-history-here').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#command-history-unique').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#command-history-outcome').value === 'success' &&
        document.querySelectorAll('#command-history-results button').length === 1
    """, "combined history filters lost the current successful command")
    driver.click("#command-history-reset")
    driver.type("#command-history-query", "\ue009\ue010\ue000")
    check(driver, """
        document.activeElement === document.querySelector('#command-history-results li:last-child button')
    """, "Ctrl+End did not reach the last command")
    driver.click("#command-history-close")
    palette(driver, ":missing-workflow")
    check(driver, """
        document.activeElement.id === 'workflow-search' && document.activeElement.value === 'missing-workflow'
    """, "palette did not route the exact workflow query")
    driver.click("#workflow-close")
    current = "#workspace-group-tab-list button[aria-current]"
    driver.type(current, "\ue008\ue03a\ue000")  # Shift+F10
    driver.click('[data-tab-action="mark"]')
    check(driver, "document.querySelector(arguments[0]).dataset.marked === 'true'", "tab menu did not mark", current)
    driver.type(current, "\ue008\ue03a\ue000")
    driver.click('[data-tab-action="mark"]')
    palette(driver, "#jsh")
    check(driver, "document.activeElement.id === 'ime-input'", "tab search did not return to the shell")
    cards = "#terminal-chat-transcript .command-block"
    count = driver.execute("return document.querySelectorAll(arguments[0]).length", [cards])
    assert count >= 4
    driver.type("#ime-input", "\ue009\ue008a\ue000")
    check(driver, """
        document.querySelectorAll('.command-block[data-included=true]').length === arguments[0] &&
        !document.querySelector('#block-review').disabled
    """, "select all did not select the retained rows", count)
    driver.type("#ime-input", "\ue009\ue008k\ue000")
    check(driver, "document.activeElement.id === 'block-clear-cancel'", "clearing did not default to Cancel")
    driver.click("#block-clear-cancel")
    assert driver.execute("return document.querySelectorAll(arguments[0]).length", [cards]) == count
    driver.type("#ime-input", "\ue009\ue008k\ue000")
    driver.click("#block-clear-confirm")
    check(driver, """
        !document.querySelector('.command-block') && !document.querySelector('#block-undo').disabled
    """, "confirmed clear did not offer Undo")
    driver.click("#block-undo")
    check(driver, """
        document.querySelectorAll('.command-block').length === arguments[0] &&
        document.activeElement.id === 'ime-input'
    """, "Undo did not restore the transcript and keyboard focus", count)
    driver.click("#command-palette-open")
    driver.type("#command-palette-query", "split\ue00c")
    check(driver, "!document.querySelector('#command-palette').open", "Escape did not dismiss search")
    driver.type("#ime-input", "\ue009\ue008\ue00ag\ue000")
    check(driver, """
        document.activeElement.id === 'library-query' && document.activeElement.value === 'kind:cli'
    """, "CLI search shortcut did not focus the filtered sidebar")
    rows(driver, 2)
    driver.click("#library-reset")
    palette(driver, "?provider:codex")
    check(driver, """
        document.activeElement.id === 'library-query' && document.activeElement.value === 'provider:codex'
    """, "workspace search was not routed to the sidebar")
    rows(driver, 2)
    driver.click("#library-reset")
    rows(driver, 2)
    print(json.dumps({"palette_search": True, "tab_actions": True, "block_clear_and_undo": True}), flush=True)


def exercise_shell(driver, owned):
    check(driver, """
        location.protocol === 'tauri:' && location.hostname === 'localhost' &&
        document.querySelector('#fit-size').checked && document.activeElement.id === 'ime-input' &&
        document.querySelector('#active-pane').dataset.presentation === 'block' &&
        document.querySelector('#terminal-block-mode').getAttribute('aria-pressed') === 'true'
    """, "the default startup did not open a fitted jsh Block prompt")
    readings = []
    identities = set()
    for number, (button, mode) in enumerate([(None, "block"), (None, "block"),
                                            ("#terminal-shell-mode", "terminal"),
                                            ("#terminal-chat-toggle", "chat"),
                                            ("#terminal-block-mode", "block")]):
        if button:
            driver.click(button)
        check(driver, """
            document.activeElement.id === 'ime-input' &&
            document.querySelector('#active-pane').dataset.presentation === arguments[0] &&
            (arguments[0] === 'terminal' || document.querySelector('#active-pane').dataset.chatSurface === 'prompt') &&
            document.querySelector('#terminal-size').textContent ===
              document.querySelector('#cols').value + ' × ' + document.querySelector('#rows').value &&
            ((r) => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight)
              (document.querySelector('#ime-input').getBoundingClientRect())
        """, "the live prompt is not fitted, visible and focused in " + mode, mode)
        pid, grid = owned / f"pid-{number}", owned / f"grid-{number}"
        marker = f"result-{number}"
        driver.type("#ime-input", f"echo $$ > {pid.name}; stty size > {grid.name}; echo {marker}" + ENTER)
        wait_for(lambda: grid.exists() and grid.stat().st_size, f"jsh did not receive command {number}")
        identities.add(NATIVE["shell_identity"](pid))
        height, width = map(int, grid.read_text().split())
        # A two-line dock must not reduce the actual grid inherited by programs to a few rows.
        assert height >= 12 and width >= 40, (mode, height, width)
        readings.append([height, width])
        if mode != "terminal":
            check(driver, """
                document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
                Array.from(document.querySelectorAll('#terminal-chat-transcript [aria-label="Command output"]'))
                  .some(node => (node.value ?? node.textContent).trim() === arguments[0])
            """, f"finished output {marker} never reached its {mode} card", marker)
    assert readings[0] == readings[1] == readings[-1], f"identical Block prompts changed the PTY grid {readings}"
    assert len(identities) == 1, "presentation changes replaced the live shell"
    identity = identities.pop()
    assert identity[1] and NATIVE["birth"](identity[0]) == identity[1]
    print(json.dumps({"same_jsh_across_modes": True, "pty_grids": readings}), flush=True)
    return identity


@contextlib.contextmanager
def workbench_provider(env):
    """Keep streaming Chat receipts separate from manually released Shell Agent turns."""
    chat, turns = [], []
    first, later = threading.Event(), threading.Event()

    def message(content, done=True):
        return (json.dumps({"message": {"role": "assistant", "content": content}, "done": done}) + "\n").encode()

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            if self.path != "/api/chat" or not 0 < length <= 1024 * 1024 or self.headers.get("Authorization"):
                return self.send_error(400)
            body = json.loads(self.rfile.read(length))
            if body.get("stream") is True:
                chat.append(body)
                gate = first if len(chat) == 1 else later
                head = message("First streamed segment. ", False)
                tail = message("Final durable segment.")
            elif body.get("stream") is False:
                reply = queue.Queue(maxsize=1)
                turns.append((body, reply))
                try:
                    head = message(json.dumps(reply.get(timeout=30)))
                except queue.Empty:
                    return self.send_error(504)
                tail = b""
            else:
                return self.send_error(400)
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson" if tail else "application/json")
                self.send_header("Content-Length", str(len(head) + len(tail)))
                self.end_headers()
                self.wfile.write(head)
                self.wfile.flush()
                if tail and gate.wait(timeout=55):
                    self.wfile.write(tail)

    with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        env.update(AETHER_AI_PROVIDER="ollama", AETHER_AI_BASE_URL=f"http://127.0.0.1:{server.server_port}",
                   AETHER_AI_MODEL="isolated-aether-fixture", AETHER_AI_MAX_TOKENS="64")
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield (chat, first, later), turns
        finally:
            first.set()
            later.set()
            server.shutdown()
            worker.join(timeout=3)


def exercise_shell_agent(driver, owned, turns):
    task = "Review this request\n只提供建议"
    feedback = "Use a different filename"
    rejected, proposed = "echo refused > agent-rejected", "echo proposed > agent-proposed"
    edited, suffix = "printf reviewed > agent-proof", "; echo $$ > agent-pid"
    receipt, pid = owned / "agent-proof", owned / "agent-pid"

    def open_agent():
        driver.type("#ime-input", "\ue009\ue00ag\ue000")
        check(driver, "document.activeElement.id === 'shell-agent-input'",
              "Ctrl+Alt+G did not focus the Shell Agent composer")

    def closed():
        check(driver, """
            !document.querySelector('#shell-agent').getClientRects().length && document.activeElement.id === 'ime-input'
        """, "Shell Agent did not return input to the original prompt")

    def request(number, expected):
        check(driver, "!!document.querySelector('#shell-agent-stop:enabled')?.getClientRects().length",
              f"Shell Agent request {number} did not become pending")
        wait_for(lambda: len(turns) >= number, f"Shell Agent request {number} was missing")
        assert len(turns) == number, "Shell Agent sent an extra request"
        body, reply = turns[-1]
        assert [msg["role"] for msg in body["messages"]] == ["system", "user"]
        prompt = body["messages"][-1]["content"]
        assert expected in prompt, f"Shell Agent request {number} omitted the user instruction"
        packet = json.dumps(body, ensure_ascii=False)
        assert all(value not in packet for value in ("result-4", str(owned), edited, "agent-pid")), \
            "Shell Agent shared terminal context or a local edit"
        return reply, prompt

    def review(reply, command):
        reply.put({"action": "run", "command": command})
        check(driver, """
            !document.querySelector('#shell-agent-review').hidden &&
            document.querySelector('#shell-agent-draft').value === arguments[0] &&
            !document.querySelector('#shell-agent-insert').disabled
        """, "the proposed command was not offered for review", command)
        assert not (owned / "agent-rejected").exists() and not (owned / "agent-proposed").exists(), \
            "a proposal ran before approval"

    def reset():
        driver.click("#shell-agent-reset")
        check(driver, """
            document.activeElement.id === 'shell-agent-input' && !document.activeElement.value &&
            document.querySelector('#shell-agent-review').hidden &&
            !document.querySelector('#shell-agent-turns').childElementCount
        """, "New task retained the previous task")

    open_agent()
    driver.type("#shell-agent-input", task.replace("\n", ENTER))
    check(driver, "document.querySelector('#shell-agent-input').value === arguments[0]",
          "plain Enter submitted the Shell Agent draft instead of inserting a newline", task)
    assert not turns, "opening or drafting sent a request"
    driver.type("#shell-agent-input", "\ue009" + ENTER + "\ue000")
    first, _ = request(1, task)
    review(first, rejected)
    driver.type("#shell-agent-feedback", feedback)
    driver.click("#shell-agent-reject")
    second, transcript = request(2, feedback)
    assert task in transcript and rejected in transcript
    review(second, proposed)
    driver.clear("#shell-agent-draft")
    driver.type("#shell-agent-draft", edited)
    check(driver, """
        document.querySelector('#shell-agent-draft').value === arguments[0] &&
        !document.querySelector('#shell-agent-insert').disabled
    """, "the edited command never passed inspection", edited)
    driver.click("#shell-agent-insert")
    closed()
    # A leading semicolon only works as a continuation of an editable command.
    driver.type("#ime-input", suffix)
    assert not receipt.exists() and not pid.exists(), "insertion ran without pressing Enter"
    driver.type("#ime-input", ENTER)
    wait_for(lambda: receipt.is_file() and receipt.read_text() == "reviewed" and pid.is_file() and pid.stat().st_size,
             "the edited command and appended text did not run after Enter")
    assert NATIVE["shell_identity"](pid) == NATIVE["shell_identity"](owned / "pid-0")
    assert not (owned / "agent-rejected").exists() and not (owned / "agent-proposed").exists()
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#command-block-list .command-block:last-child code')?.textContent === arguments[0]
    """, "the edited command did not finish in one terminal block", edited + suffix)

    open_agent()
    driver.type("#shell-agent-input", "Hold this reply")
    driver.click("#shell-agent-send")
    pending, transcript = request(3, "Hold this reply")
    assert feedback in transcript and proposed in transcript
    driver.click("#shell-agent-stop")
    check(driver, "!!document.querySelector('#shell-agent-retry:enabled')?.getClientRects().length",
          "the stopped request was not retryable")
    driver.click("#shell-agent-retry")
    retry, _ = request(4, "Hold this reply")
    pending.put({"action": "say", "message": "Stale reply"})
    retry.put({"action": "say", "message": "Retry complete"})
    check(driver, """
        document.querySelector('#shell-agent-turns').textContent.includes('Retry complete') &&
        !document.querySelector('#shell-agent-turns').textContent.includes('Stale reply')
    """, "the explicit retry did not deliver the current answer")
    reset()
    driver.type("#shell-agent-input", "Close while pending")
    driver.click("#shell-agent-send")
    pending, transcript = request(5, "Close while pending")
    assert all(value not in transcript for value in (feedback, rejected, proposed, "Hold this reply", "Retry complete"))
    driver.click("#shell-agent-close")
    closed()
    pending.put({"action": "say", "message": "Stale reply"})
    open_agent()
    check(driver, """
        !!document.querySelector('#shell-agent-retry:enabled')?.getClientRects().length &&
        !document.querySelector('#shell-agent-turns').textContent.includes('Stale reply')
    """, "closing Shell Agent did not cancel its pending request")
    reset()
    driver.click("#shell-agent-close")
    closed()
    assert len(turns) == 5
    print(json.dumps({"shell_agent_review_before_execution": True, "shell_agent_feedback_and_edit": True,
                      "shell_agent_private_edits_and_reset": True,
                      "shell_agent_stop_retry_and_close": True, "shell_agent_requests": len(turns)}), flush=True)


def exercise_bundled_workflows(driver):
    grid = driver.execute("return document.querySelector('#terminal-size').textContent")
    driver.type("#ime-input", "\ue009\ue008m\ue000")
    check(driver, """
        document.activeElement.id === 'workflow-search' &&
        document.querySelectorAll('#workflow-results button').length === 6 &&
        document.querySelector('#workflow-results').textContent.includes('Create feature branch')
    """, "the shared workflow examples were missing in a fresh profile")
    driver.click("#workflow-help")
    check(driver, """
        !document.querySelector('#workflow-location').hidden &&
        document.querySelector('#workflow-location').textContent.includes('aether/workflows')
    """, "the workflow picker did not show the user override directory")
    driver.type("#workflow-search", "find large files")
    check(driver, "document.querySelectorAll('#workflow-results button').length === 1",
          "the example search did not settle on one workflow")
    driver.click("#workflow-reload")
    check(driver, """
        !document.querySelector('#workflow-reload').disabled &&
        document.querySelector('#workflow-search').value === 'find large files' &&
        document.querySelector('#workflow-results button')?.textContent === 'Find large files'
    """, "reloading workflows discarded the search")
    driver.type("#workflow-search", ENTER)
    check(driver, """
        document.querySelector('#workflow-origin').textContent.includes('find-large-files.yaml') &&
        Array.from(document.querySelectorAll('#workflow-args input'), input => input.value).join('|') === '.|50M|20' &&
        document.querySelector('#workflow-insert').getBoundingClientRect().bottom <= innerHeight &&
        document.querySelector('#terminal-size').textContent === arguments[0]
    """, f"workflow preview lost the defaults, obscured the action or resized the terminal from {grid}", grid)
    driver.click("#workflow-close")
    check(driver, "document.activeElement.id === 'ime-input'", "workflow preview did not restore terminal focus")
    print(json.dumps({"shared_workflows": 6, "workflow_reload_and_preview": True}), flush=True)


def exercise_running(driver):
    driver.type("#ime-input", "/bin/sleep 30" + ENTER)
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'running' &&
        document.querySelector('#running-name').textContent === 'sleep' &&
        !document.querySelector('#running-stop').disabled && !document.querySelector('#running-stop').hidden &&
        document.querySelector('#running-time').textContent.includes(':')
    """, "the foreground job never became interruptible")
    driver.click("#running-live")
    check(driver, "document.activeElement.id === 'ime-input'", "Live did not return to the foreground program")
    driver.click("#running-stop")
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#running-command').hidden && document.querySelector('#running-stop').disabled &&
        document.querySelector('#command-block-list .command-block:last-child').textContent.includes('Exit 130') &&
        document.activeElement.id === 'ime-input'
    """, "a single explicit Ctrl+C did not return to the same shell prompt")
    print(json.dumps({"running_foreground_and_interrupt": True}), flush=True)


def exercise_shortcuts(driver, env):
    # Keep the headless validator synchronized with all exposed actions,
    # including shortcuts without default keys or a currently available target.
    registry = Path(__file__).resolve().parents[1] / "src-tauri/src/shortcut_actions.txt"
    expected = sorted(row.split()[0] for row in registry.read_text().splitlines() if row.strip())
    driver.click("#shortcut-settings-open")
    check(driver, """
        document.querySelectorAll('#shortcut-settings-list code').length > 0
    """, "Shortcuts did not list actions")
    actions = driver.execute("""
        return Array.from(document.querySelectorAll('#shortcut-settings-list code'), e => e.textContent).sort()
    """)
    assert actions == expected, (set(actions) ^ set(expected), len(actions), len(expected))
    path = Path(env["XDG_CONFIG_HOME"]) / "aether/keybindings.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x") as settings:
        settings.write('"F7" = "connect_remote_1"\n')
        settings.write('"F8" = "open_palette"\n"F9" = "session:typo"\n"Ctrl+V" = "session:new"\n')
    check(driver, """
        document.querySelector('#shortcut-settings-status').textContent.includes('unknown action') &&
        document.querySelector('#shortcut-settings-status').textContent.includes('terminal clipboard') &&
        Array.from(document.querySelectorAll('#shortcut-settings-list li')).some(row =>
          row.querySelector('code').textContent === 'ui:command_palette' && row.textContent.includes('F8'))
    """, "invalid entries disabled the valid palette alias or went undiagnosed")
    driver.click("#shortcut-settings form button")
    driver.type("#ime-input", "\ue038")  # F8
    check(driver, "document.querySelector('#command-palette').open", "the palette alias did not run")
    driver.type("#command-palette-query", "\ue00c")
    check(driver, "document.activeElement.id === 'ime-input'", "the command palette did not return focus")
    driver.type("#ime-input", "\ue037")  # F7
    check(driver, """
        document.querySelector('#remote-hosts').open && !document.querySelector('#remote-host-confirm').hidden &&
        document.querySelector('#remote-host-confirm-name').textContent === 'Fixture SSH' &&
        document.querySelector('#remote-host-details').textContent.includes('tester@fixture.invalid:2222') &&
        !document.querySelector('#remote-host-back').disabled
    """, "connect_remote_1 did not open a review of the first host")
    driver.click("#remote-host-back")
    check(driver, """
        !document.querySelector('#remote-host-browse').hidden &&
        document.querySelectorAll('#remote-host-list li').length === 2
    """, "cancelling the shortcut review did not return to the saved host list")
    driver.click("#remote-host-close")
    check(driver, """
        !document.querySelector('#remote-hosts').open && document.activeElement.id === 'ime-input' &&
        document.querySelector('#workspace-group-tab-list').childElementCount === 1
    """, "closing the host picker lost terminal focus or opened a new tab")
    assert not list(Path(env["HOME"]).glob("remote-*.argv")), "the remote shortcut bypassed review"
    driver.type("#ime-input", "\ue009\ue008s\ue000")
    check(driver, """
        document.activeElement.id === 'remote-host-search' &&
        document.querySelectorAll('#remote-host-list li').length === 2
    """, "Ctrl+Shift+S did not open the remote host picker")
    driver.type("#remote-host-search", "fixture docker" + ENTER)
    check(driver, """
        document.activeElement.id === 'remote-host-back' &&
        document.querySelector('#remote-host-confirm-name').textContent === 'Fixture Docker'
    """, "the filtered Docker connection did not default to Cancel")
    config = Path(env["XDG_CONFIG_HOME"]) / "aether/remote-hosts.toml"
    original = config.read_text()
    config.write_text(original.replace("fixture-box", "changed-box"))
    driver.click("#remote-host-launch-confirm")
    check(driver, """
        document.querySelector('#remote-hosts').open &&
        document.querySelector('#remote-host-status').textContent.includes('Reload') &&
        document.querySelector('#workspace-group-tab-list').childElementCount === 1
    """, "a changed host did not invalidate its previous review")
    assert not list(Path(env["HOME"]).glob("remote-*.argv")), "stale review launched a transport"
    config.write_text(original)
    driver.click("#remote-host-back")
    driver.click("#remote-host-close")
    path.unlink()
    check(driver, """
        !document.querySelector('#shortcut-settings-status').textContent &&
        document.activeElement.id === 'ime-input'
    """, "the original shortcut settings and input focus did not return")
    print(json.dumps({"shortcut_action_ids": len(expected), "shortcut_alias_and_diagnostics": True,
                      "remote_shortcut_review_and_cancel": True, "remote_stale_review_refused": True}), flush=True)


def exercise_layout(driver):
    def width(selector):
        return driver.execute("return Math.round(document.querySelector(arguments[0]).getBoundingClientRect().width)",
                              [selector])

    def resize(w, h):
        driver.command("POST", "/window/rect", {"x": 0, "y": 0, "width": w, "height": h})

    sidebar = "#terminal-sidebar"
    original = width(sidebar)
    assert 180 <= original <= 480
    driver.type("#sidebar-resize", "\ue014")  # Right
    wait_for(lambda: width(sidebar) == original + 8, "sidebar separator ignored a keyboard step")
    NATIVE["drag_pane_divider"](driver, "#sidebar-resize", 4)
    wait_for(lambda: width(sidebar) > original + 16, "drag did not widen the sidebar")
    preferred = width(sidebar)
    resize(600, 540)
    wait_for(lambda: width(sidebar) == 0, "narrow sidebar did not collapse")
    pane = width("#active-pane")
    driver.click("#terminal-sidebar-toggle")
    wait_for(lambda: width(sidebar) == preferred, "the drawer lost the selected width")
    assert width("#active-pane") == pane, "temporary sidebar resized the underlying shell"
    driver.click("#terminal-tab")
    wait_for(lambda: width(sidebar) == 0, "return to the terminal did not dismiss the drawer")
    resize(1080, 720)
    wait_for(lambda: width(sidebar) == preferred, "width did not recover when the window was enlarged")
    driver.type("#sidebar-resize", ENTER)
    wait_for(lambda: width(sidebar) == original, "reset did not recover the default sidebar width")
    driver.click("#show-session-tools")
    check(driver, "document.querySelector('#session-tools').open", "inspector did not open")
    right = width("#session-tools")
    assert right >= 260
    driver.type("#session-resize", "\ue014")
    wait_for(lambda: width("#session-tools") == right - 8, "inspector resized in the wrong direction")
    driver.click("#show-session-tools")
    driver.click("#settings-open")
    driver.click("#tabs-enabled")
    driver.click("#appearance-close")
    wait_for(lambda: width(".terminal-tabs-bar") == 0, "settings did not hide the tab strip")
    driver.click("#settings-open")
    driver.click("#tabs-enabled")
    driver.click("#appearance-close")
    wait_for(lambda: width(".terminal-tabs-bar") > 0, "the tab strip did not return")
    check(driver, "document.body.scrollTop === 0 && document.body.scrollHeight <= innerHeight",
          "opening the inspector lengthened the document")
    print(json.dumps({"sidebar_drag_keys_drawer": True, "inspector_and_tabs": True}), flush=True)


def exercise_cli(driver, env, profiles):
    trace = Path(env["AETHER_WORKSPACE_TRACE"])
    received = Path(env["AETHER_WORKSPACE_INPUT"])
    rows(driver, 2)
    labels = driver.execute("return Array.from(document.querySelectorAll('.library-open'), n => n.textContent)")
    assert len(set(labels)) == 2 and all("Workspace fixture" in label for label in labels)
    assert not trace.exists(), "listing sessions started a provider"
    driver.click(".library-more")
    driver.click("#conversation-pin")
    rows(driver, 2)
    driver.click("#library-pinned")
    rows(driver, 1)
    for position in (1, 2):
        label = driver.execute(f"return document.querySelector('#library-rows > li:nth-child({position}) strong').textContent")
        driver.click(f"#library-rows > li:nth-child({position}) .library-open")
        check(driver, """
            document.querySelector('#terminal-tools').dataset.center === 'agent-workspace' &&
            document.activeElement.id === 'workspace-input' && !document.activeElement.disabled &&
            document.activeElement.getBoundingClientRect().bottom <= innerHeight
        """, "the selected CLI did not receive a visible writable input")
        assert driver.execute("""
            return document.querySelector('#workspace-selection').hidden &&
                document.querySelector('#workspace-project-context').textContent.startsWith(arguments[0])
        """, [label.removeprefix('★ ')])
        driver.type("#workspace-input", f"from-sidebar-{position}" + ENTER)
        wait_for(lambda: received.exists() and len(received.read_text().splitlines()) == position,
                 "CLI input was not delivered")
        if position == 1:
            driver.type("#workspace-input", "\ue009]\ue000")  # Ctrl+]
        else:
            driver.click("#workspace-detach")
        check(driver, "document.querySelector('#workspace-status').textContent.startsWith('Terminal detached')",
              "CLI detach did not release its lease")
        if position == 1:
            driver.click("#library-reset")
        rows(driver, 2)
    launches = [line.split("|") for line in trace.read_text().splitlines()]
    assert len(launches) == 2 and {row[1] for row in launches} == set(profiles)
    assert all(row[3] == NATIVE["WORKSPACE_ID"] for row in launches)
    assert received.read_text().splitlines() == ["from-sidebar-1", "from-sidebar-2"]
    driver.click('[data-activity="running"]')
    rows(driver, 2)
    driver.click('[data-activity="attention"]')
    rows(driver, 0)
    driver.click("#library-reset")
    rows(driver, 2)
    back(driver)
    print(json.dumps({"distinct_cli_profiles": True, "pin_filters_detach": True}), flush=True)


def exercise_drafts(driver):
    first, second = "保留中文 alpha", "second local draft"

    def draft(text):
        check(driver, """
            document.querySelector('#terminal-tools').dataset.center === 'workspace-api' &&
            document.activeElement.id === 'chat-draft' && document.activeElement.value === arguments[0]
        """, "opened the wrong draft or did not return keyboard focus to the composer", text)

    driver.click("#library-kind option[value=Api]")
    rows(driver, 0)
    new_session(driver, "api")
    check(driver, """
        !document.querySelector('#api-dock').hidden &&
        !document.querySelector('#terminal-panes').inert &&
        document.activeElement.id === 'chat-draft' && !document.activeElement.value &&
        document.querySelector('#chat-thread').clientHeight > 200 &&
        document.querySelector('#chat-form').getBoundingClientRect().bottom > innerHeight - 40
    """, "wide-window AI chat did not dock beside the live terminal")
    rows(driver, 1)
    driver.type("#chat-draft", first)
    driver.click("#remote-tab")
    check(driver, """
        document.querySelector('#terminal-panel').hidden &&
        document.querySelector('#workspace-chat-open').getAttribute('aria-pressed') === 'false'
    """, "a hidden dock remained active on the remote desktop")
    driver.click("#workspace-chat-open")
    check(driver, """
        !document.querySelector('#terminal-panel').hidden && document.activeElement.id === 'chat-draft' &&
        document.activeElement.value === arguments[0]
    """, "one click did not restore the draft from the remote desktop", first)
    driver.click("#rail-files")
    check(driver, "document.querySelector('#terminal-tools').dataset.center === 'ssh-files'",
          "the files panel did not open next to chat")
    driver.click("#chat-hide")
    check(driver, """
        document.activeElement.id === 'center-heading' && document.querySelector('#terminal-panes').inert
    """, "hiding chat lost focus behind the active tool")
    back(driver)
    driver.click("#workspace-chat-open")
    check(driver, "document.activeElement.id === 'chat-draft' && document.activeElement.value === arguments[0]",
          "reopening the dock lost the selected draft", first)
    width = driver.execute("return document.querySelector('#api-dock').offsetWidth")
    driver.type("#chat-resize", "\ue014")
    check(driver, "document.querySelector('#api-dock').offsetWidth === arguments[0]",
          "the chat width did not follow its own right-hand divider", width - 8)
    driver.click("#show-session-tools")
    check(driver, "document.querySelector('#api-dock').hidden && document.querySelector('#session-tools').open",
          "session controls and chat overlapped")
    driver.click("#show-session-tools")
    check(driver, "!document.querySelector('#api-dock').hidden", "the inspector lost the docked editor")
    driver.command("POST", "/window/rect", {"x": 0, "y": 0, "width": 660, "height": 600})
    check(driver, """
        document.querySelector('#api-dock').classList.contains('chat-overlay') &&
        document.querySelector('#active-pane').clientWidth > 420 &&
        document.querySelector('#chat-draft').value === arguments[0]
    """, "narrow chat overlay lost the draft or compressed the terminal", first)
    driver.type("#chat-draft", "\ue009\ue008\ue00aa\ue000")
    check(driver, "document.querySelector('#api-dock').hidden && document.activeElement.id === 'ime-input'",
          "the chat shortcut did not return input to the live shell")
    driver.command("POST", "/window/rect", {"x": 0, "y": 0, "width": 1080, "height": 720})
    driver.type("#ime-input", "\ue009\ue008\ue00aa\ue000")
    check(driver, """
        document.querySelector('#api-dock').offsetWidth === arguments[0] &&
        document.activeElement.id === 'chat-draft' && document.activeElement.value === arguments[1]
    """, "reopening the chat changed the saved width or draft", width - 8, first)
    driver.click("#chat-expand")
    draft(first)
    driver.click("#chat-pin")
    check(driver, """
        !document.querySelector('#api-dock').hidden && document.activeElement.id === 'chat-draft' &&
        document.activeElement.value === arguments[0] && document.querySelectorAll('#chat-draft').length === 1
    """, "docking replaced the active draft", first)
    driver.click("#chat-expand")
    draft(first)
    print(json.dumps({"chat_dock_and_expand": True, "chat_shortcut_and_width": True}), flush=True)
    driver.click(".library-more")
    assert driver.execute("return document.querySelector('#conversation-archive').disabled")
    driver.clear("#conversation-name")
    driver.type("#conversation-name", "First conversation")
    driver.click("#conversation-save")
    rows(driver, 1)
    check(driver, "document.querySelector('.library-open strong').textContent.includes('First conversation')",
          "renaming the active conversation did not reach the sidebar")
    new_session(driver, "api")
    draft("")
    rows(driver, 2)
    driver.type("#chat-draft", second)
    for expected in [first, second]:
        driver.click(".library-open:not([aria-current])")
        draft(expected)
        rows(driver, 2)
    driver.click("#chat-detach")
    check(driver, "document.querySelector('#chat-view').hidden", "API view did not detach")
    rows(driver, 2)
    driver.type("#library-query", "First conversation")
    rows(driver, 1)
    driver.click(".library-more")
    driver.click("#conversation-archive")
    rows(driver, 0)
    driver.click("#library-archive option[value=archived]")
    rows(driver, 1)
    assert driver.execute("return document.querySelector('.library-open').disabled")
    driver.click(".library-more")
    driver.click("#conversation-archive")
    rows(driver, 0)
    driver.click("#library-archive option[value=active]")
    rows(driver, 1)
    # Enter immediately after typing must await the debounced final query.
    # The unfiltered list starts with a pinned CLI that must not receive it.
    driver.click("#library-reset")
    rows(driver, 4)
    driver.type("#library-query", "First conversation" + ENTER)
    draft(first)
    driver.click("#chat-detach")
    check(driver, "document.querySelector('#chat-view').hidden", "restored API view did not detach")
    driver.click("#library-reset")
    rows(driver, 4)
    back(driver)
    print(json.dumps({"unsent_drafts_restored": True, "rename_archive_restore": True}), flush=True)


def exercise_block_question(driver, fixture):
    requests, first, later = fixture
    first.set()
    later.set()
    marker = "AETHER_OUTPUT_ONCE"
    command = "printf 'AETHER_%s\\n' OUTPUT_ONCE"
    driver.type("#ime-input", command + ENTER)
    card = "#command-block-list .command-block:last-child"
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector(arguments[0] + ' code')?.textContent === arguments[1]
    """, "reviewable command did not finish", card, command)
    driver.click(card + " summary")
    for expanded in [False, True]:
        driver.type(card + " summary", "\ue009\ue00az\ue000")
        check(driver, "document.querySelector(arguments[0]).open === arguments[1]",
              "the selected output did not toggle", card, expanded)
    for number, share in enumerate((False, True), 1):
        driver.type(card + " summary", "\ue009\ue008q\ue000")
        check(driver, """
            !document.querySelector('#chat-block').hidden && !document.querySelector('#chat-block-include').checked &&
            document.querySelector('#chat-block-command').textContent === arguments[0] &&
            document.querySelector('#chat-block-output').textContent.trim() === arguments[1] &&
            document.activeElement.id === 'chat-draft' && !document.activeElement.value
        """, "Ctrl+Shift+Q did not present an unsent local command preview", command, marker)
        if share:
            driver.click("#chat-block-include")
        driver.click("#chat-block-suggest")
        assert len(requests) == number - 1
        driver.click("#chat-send")
        wait_for(lambda: len(requests) == number, "the loopback provider did not receive the confirmed question")
        body = requests[-1]["messages"]
        assert body[-1]["role"] == "user" and "OUTPUT_ONCE" in body[-1]["content"]
        assert (marker in body[-1]["content"]) == share
        assert all("OUTPUT_ONCE" not in msg["content"] for msg in body[:-1])
        check(driver, """
            document.querySelector('#chat-block').hidden &&
            document.querySelector('#chat-history').textContent.includes('Final durable segment.')
        """, "the reviewed block was not consumed once")
        assert "OUTPUT_ONCE" not in driver.execute("return document.querySelector('#chat-history').textContent")
        if share:
            snippet = "echo '示例'\n"
            question = "Brief follow up\n~~~sh\n" + snippet + "~~~"
            driver.type("#chat-draft", question.replace("\n", ENTER))
            driver.click("#chat-send")
            wait_for(lambda: len(requests) == number + 1, "the follow-up question did not reach the provider")
            follow_up = requests[-1]["messages"]
            assert follow_up[-1]["content"] == question
            assert all("OUTPUT_ONCE" not in msg["content"] for msg in follow_up)
            check(driver, """
                document.querySelectorAll('#chat-history .chat-assistant').length === 2
            """, "the follow-up answer did not finish")
            message = "#chat-history .chat-user:nth-last-child(2)"
            for kind, expected in (("message", question), ("code", snippet)):
                driver.click(message + " .chat-copy-" + kind)
                check(driver, "document.querySelector('#chat-status').textContent === arguments[0]",
                      "copy from chat did not complete", kind.capitalize() + " copied.")
                if shutil.which("xclip"):
                    clipboard = subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4)
                    assert clipboard == expected.encode(), f"incorrect {kind} copy"
            driver.type("#chat-draft", "\ue009f\ue000")
            check(driver, "document.activeElement.id === 'chat-find-query'", "Ctrl+F left the conversation")
            driver.type("#chat-find-query", "Final durable")
            check(driver, "document.querySelector('#chat-find-count').textContent === '1 / 2'",
                  "message search missed a saved response")
            driver.type("#chat-find-query", ENTER)
            check(driver, "document.querySelector('#chat-find-count').textContent === '2 / 2'",
                  "Enter did not move to the next saved response")
            driver.type("#chat-find-query", "\ue00c")
        driver.click("#chat-detach")
        check(driver, "document.querySelector('#chat-view').hidden", "the block conversation did not detach")
        back(driver)
    # At the live PTY, WebKit can deliver Ctrl and Alt while the backend
    # is still acknowledging the modifier events for this same chord.
    driver.type("#ime-input", "\ue009\ue010\ue000")
    driver.type("#ime-input", "false" + ENTER)
    check(driver, """
        document.querySelector(arguments[0] + ' code')?.textContent === 'false' &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt'
    """, "the failed command did not reach the live transcript", card)
    driver.type("#ime-input", "\ue009\ue00ae\ue000")
    check(driver, """
        document.querySelector('#chat-block-command').textContent === 'false' &&
        document.querySelector('#chat-block-suggest').textContent === 'Why did this command fail?'
    """, "Ctrl+Alt+E at the live prompt did not select the latest failure")
    driver.click("#chat-block-remove")
    assert driver.execute("return document.querySelector('#chat-block').hidden") and len(requests) == 3
    driver.click("#chat-detach")
    check(driver, "document.querySelector('#chat-view').hidden", "the failure review did not detach")
    back(driver)
    print(json.dumps({"command_review_before_send": True, "output_opt_in": True, "single_message_scope": True,
                      "latest_failure_from_prompt": True, "message_and_code_copy": True}), flush=True)


def prepare_remote_hosts(env, launch):
    # Neither transport ever leaves the local PTY. Preserve argv boundaries
    # and keep the launcher's PID when the fixture becomes interactive.
    env["JSH_REMOTE_SSH_ARGS"] = "-C"
    for program in ("ssh", "docker"):
        stub = launch / program
        stub.write_text(r"""#!/bin/sh
set -eu
printf '%s\0' "$$" "$PWD" "${JSH_SESSION_ID-}" "${OLDPWD-}" "${JSH_REMOTE_SSH_ARGS-}" "$@" >> "$HOME/remote-${0##*/}.argv"
exec /bin/sh -i
""")
        stub.chmod(0o700)
        if shutil.which(program, path=env["PATH"]) != str(stub):
            raise RuntimeError(f"refusing to run without the private {program} fixture")
    path = Path(env["XDG_CONFIG_HOME"]) / "aether/remote-hosts.toml"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_text("""[[remote_hosts]]
name = "Fixture SSH"
host = "fixture.invalid"
user = "tester"
docker = false
ssh_args = ["-p", "2222"]
remote_shell = "jsh"
connection = "jsh"

[[remote_hosts]]
name = "Fixture Docker"
host = "fixture-box"
user = "worker"
docker = true
remote_shell = "/bin/sh"
connection = "jsh"
""")
    path.chmod(0o600)


def exercise_remote_hosts(driver, owned, source):
    group = driver.execute("return document.querySelector('#workspace-group-tab-list [aria-current]').dataset.groupId")
    cases = [
        ("ssh", ["-t", "-p", "2222", "--", "tester@fixture.invalid", "jsh"]),
        ("docker", ["exec", "-it", "-u", "worker", "fixture-box", "/bin/sh"]),
    ]
    for index, (program, expected) in enumerate(cases):
        receipt = owned / f"remote-{program}.argv"
        if program == "ssh":
            driver.click("#settings-open")
            driver.click("#settings-hosts")
        else:
            driver.click("#workspace-new summary")
            driver.click('#workspace-new [data-new="hosts"]')
        connect = f'#remote-host-list li[data-index="{index}"] [data-action="connect"]'
        check(driver, "document.querySelector(arguments[0])?.disabled === false",
              f"the saved {program} host did not load", connect)
        driver.click(connect)
        check(driver, "document.querySelector('#remote-host-launch-confirm:enabled')?.getClientRects().length",
              f"{program} did not request launch confirmation")
        assert not receipt.exists(), f"{program} started before confirmation"
        driver.click("#remote-host-launch-confirm")
        wait_for(lambda: receipt.exists() and receipt.stat().st_size, f"the local {program} stub did not launch")
        pid, cwd, session, previous, options, *args = receipt.read_text().split("\0")
        assert args == [*expected, ""], (program, args)
        assert (cwd, session, previous, options) == ("/", "", "", ""), f"{program} inherited local shell state"
        check(driver, """
            (() => {
                const tabs = document.querySelector('#workspace-group-tab-list');
                return tabs.childElementCount === 2 &&
                    Array.from(tabs.children).some(tab => tab.dataset.groupId === arguments[0] &&
                        !tab.hasAttribute('aria-current') && !tab.disabled) &&
                    tabs.querySelector('[aria-current]')?.dataset.kind === arguments[1] &&
                    tabs.querySelector('[aria-current]')?.textContent.includes(arguments[2]) &&
                    document.querySelector('#session-state').textContent.startsWith(arguments[2]) &&
                    document.querySelector('#files-terminal-directory').disabled &&
                    document.activeElement.id === 'ime-input';
            })()
        """, f"{program} did not mark and isolate its remote tab", group, program, "SSH" if program == "ssh" else "Docker")
        assert NATIVE["birth"](source[0]) == source[1], f"{program} replaced the original shell"
        active = owned / f"active-{program}"
        driver.type("#ime-input", f'echo $$ > "$HOME/{active.name}"' + ENTER)
        wait_for(lambda: active.exists() and active.stat().st_size, f"{program} tab did not receive keyboard input")
        identity = NATIVE["shell_identity"](active)
        assert identity[0] == int(pid) and identity[1] and identity != source
        check(driver, "!document.querySelector('#terminal-close-tab').disabled", f"cannot close the {program} tab")
        driver.click("#terminal-close-tab")
        check(driver, """
            document.querySelector('#terminal-close-review').open && document.activeElement.id === 'terminal-close-cancel'
        """, f"closing the explicit {program} command did not default to Cancel")
        driver.click("#terminal-close-confirm")
        wait_for(lambda: NATIVE["birth"](identity[0]) != identity[1], f"{program} fixture survived tab close")
        check(driver, """
            document.querySelector('#workspace-group-tab-list').childElementCount === 1 &&
            document.querySelector('#workspace-group-tab-list [aria-current]')?.dataset.groupId === arguments[0] &&
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            document.activeElement.id === 'ime-input'
        """, f"closing {program} did not restore the source tab and prompt", group)
        resumed = owned / f"after-{program}"
        driver.type("#ime-input", f"echo $$ > {resumed.name}" + ENTER)
        wait_for(lambda: resumed.exists() and resumed.stat().st_size, f"no terminal input after {program}")
        assert NATIVE["shell_identity"](resumed) == source, f"the wrong shell resumed after {program}"
    print(json.dumps({"remote_jsh_argv": True, "docker_exec_argv": True, "remote_return_to_original": True}), flush=True)


def exercise_first_remote(driver, owned):
    # With no current owner the same approval must create exactly one new tab.
    receipt = owned / "remote-docker.argv"
    previous = None
    for _ in range(2):
        receipt.unlink()
        driver.click("#settings-open")
        driver.click("#settings-hosts")
        connect = '#remote-host-list li[data-index="1"] [data-action="connect"]'
        check(driver, "document.querySelector(arguments[0])?.disabled === false", "no first host choice", connect)
        driver.click(connect)
        check(driver, "document.activeElement.id === 'remote-host-back'", "first tab review lost focus")
        driver.click("#remote-host-launch-confirm")
        check(driver, """
            document.querySelector('#workspace-group-tab-list').childElementCount === 1 &&
            document.querySelector('#session-state').textContent === 'Docker · Live' &&
            document.activeElement.id === 'ime-input'
        """, "a remote shell could not open without a source tab")
        pid = int(receipt.read_bytes().split(b"\0", 1)[0])
        started = NATIVE["birth"](pid)
        assert started and (pid, started) != previous
        previous = (pid, started)
        driver.close_terminal()
        wait_for(lambda: NATIVE["birth"](pid) != started, "first remote shell survived close")
    print(json.dumps({"remote_shell_without_source_tab": True, "remote_shell_reopened_after_close": True}), flush=True)


def exercise_custom_shell(driver, owned):
    shell = owned / "custom-shell"
    proof = owned / "custom-pid"
    shell.write_text('#!/bin/sh\necho $$ > "$HOME/custom-pid"\nexec /bin/sh -i\n')
    shell.chmod(0o700)
    driver.click("#settings-open")
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "preferences unavailable")
    driver.type("#terminal-local-shell", str(shell))
    driver.click("#terminal-preferences-apply")
    check(driver, "document.querySelector('#appearance-status').textContent.startsWith('Saved.')",
          "the custom shell was not saved")
    driver.click("#appearance-close")
    driver.click("#open")
    wait_for(lambda: proof.exists() and proof.stat().st_size, "automatic mode ignored the selected shell")
    pid, started = NATIVE["shell_identity"](proof)
    driver.click("#settings-open")
    driver.click('#startup-view option[value="chat"]')
    driver.click("#appearance-close")
    driver.type("#ime-input", "\ue009\ue008t\ue000")
    check(driver, """
        document.querySelector('#active-pane').dataset.presentation === 'chat' &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        !document.querySelector('#terminal-close-tab').disabled &&
        document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
        document.activeElement.id === 'ime-input'
    """, "Ctrl+Shift+T did not open one writable jsh tab with the requested Chat view")
    assert NATIVE["shell_identity"](proof) == (pid, started)
    # Close the entire Chat tab. The pane-only Close action intentionally
    # leaves unrelated workspace tabs parked when the last split goes away.
    driver.click("#terminal-close-tab")
    check(driver, """
        document.querySelector('#terminal-close-review').open ||
        document.querySelector('#workspace-group-tab-list').childElementCount === 1
    """, "tab close did not finish or request confirmation")
    if driver.execute("return document.querySelector('#terminal-close-review').open"):
        assert driver.execute("return document.activeElement.id === 'terminal-close-cancel'")
        driver.click("#terminal-close-confirm")
    check(driver, "document.querySelector('#active-pane').dataset.presentation === 'terminal' && !document.querySelector('#close').disabled",
          "the original plain shell did not resume")
    assert NATIVE["write_from_current_tab"](driver, owned / "resumed-pid") == (pid, started)
    driver.close_terminal()
    wait_for(lambda: NATIVE["birth"](pid) != started, "the selected shell survived Close")
    print(json.dumps({"custom_shell_and_explicit_jsh": True, "new_tab_keyboard_with_modifiers": True}), flush=True)


def exercise_chat_reload(driver, fixture):
    def reopen():
        check(driver, """
            !document.querySelector('#library-query').disabled &&
            document.querySelectorAll('#library-rows .library-open').length > 0
        """, "the conversation catalog was unavailable")
        driver.clear("#library-query")
        driver.type("#library-query", "First conversation" + ENTER)
        check(driver, """
            !document.querySelector('#chat-view').hidden &&
            document.querySelector('#chat-draft').value === '保留中文 alpha' &&
            document.querySelector('#chat-block').hidden
        """, "the saved conversation could not be opened without an attachment")
    reopen()
    driver.click("#chat-pin")
    check(driver, """
        !document.querySelector('#api-dock').hidden && !!localStorage.getItem('aether.chat-last-id')
    """, "docking did not remember the open conversation")
    last_id = driver.execute("return localStorage.getItem('aether.chat-last-id')")
    width = driver.execute("return document.querySelector('#api-dock').offsetWidth")
    driver.command("POST", "/refresh", {})
    wait_for(lambda: NATIVE["opened_page"](driver), "WebKit did not reload")
    check(driver, """
        document.querySelector('#api-dock').offsetWidth === arguments[1] &&
        document.querySelector('#chat-view').hidden &&
        document.querySelector('#chat-select').value === arguments[0] &&
        document.querySelector('#chat-select').selectedOptions[0]?.textContent === 'First conversation'
    """, "startup did not restore dock width and selection without attaching", last_id, width)
    driver.click("#chat-open")
    check(driver, """
        document.activeElement.id === 'chat-draft' && document.activeElement.value === '保留中文 alpha' &&
        document.querySelector('#chat-block').hidden
    """, "opening the preselected conversation did not focus the restored draft")
    driver.click("#chat-detach")
    check(driver, "document.activeElement.id === 'chat-select'", "detach left keyboard focus on a hidden button")
    driver.click("#chat-new")
    check(driver, "document.activeElement.id === 'chat-draft' && !document.activeElement.value",
          "the new conversation did not focus the empty composer")
    requests, _, gate = fixture
    gate.clear()
    before = len(requests)
    driver.type("#chat-draft", "Cancellation test")
    driver.click("#chat-send")
    check(driver, """
        document.querySelector('#library-rows [data-state="running"] .library-open[aria-current]') &&
        Number(document.querySelector('#library-running').textContent) >= 1 &&
        document.querySelector('#chat-preview').textContent.includes('First streamed segment') &&
        !document.querySelector('#chat-cancel').disabled
    """, "the sidebar did not show the streaming request")
    driver.click("#chat-cancel")
    check(driver, """
        document.querySelector('#library-rows [data-state="idle"] .library-open[aria-current]')
          ?.textContent.includes('Request stopped') &&
        !document.querySelector('#chat-retry').disabled &&
        document.querySelector('#chat-partial-preview').textContent.includes('First streamed segment')
    """, "cancellation did not update the sidebar and preserve the incomplete answer")
    gate.set()
    driver.click("#chat-retry")
    check(driver, "document.activeElement.id === 'chat-draft' && document.activeElement.value === 'Cancellation test'",
          "reviewing the cancelled request did not focus the original draft")
    assert len(requests) == before + 1, "retry review sent a request"
    driver.click("#chat-detach")
    check(driver, "document.activeElement.id === 'chat-select'", "the catalog did not recover focus")
    print(json.dumps({"chat_reopened_after_reload": True, "dock_restored_without_attach": True,
                      "cancel_updates_sidebar": True}), flush=True)


def run(binary, jsh):
    executable = shutil.which("WebKitWebDriver")
    if not executable or not os.environ.get("DISPLAY") or not os.environ.get("XAUTHORITY"):
        raise RuntimeError("run in authenticated Xvfb with WebKitWebDriver on PATH")
    with tempfile.TemporaryDirectory(prefix="aether-workbench-") as scratch, contextlib.ExitStack() as cleanup:
        owned = Path(scratch)
        launch = owned / "bin"
        launch.mkdir()
        (launch / "jsh").symlink_to(jsh)
        display = ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")
        env = {key: os.environ[key] for key in display if key in os.environ}
        env.update(HOME=scratch, PATH=f"{launch}:/usr/bin:/bin", LC_ALL="C.UTF-8", SHELL="/bin/bash",
                   GDK_BACKEND="x11", LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1",
                   TAURI_WEBVIEW_AUTOMATION="true")
        # A system-wide workflow library must neither mask missing build
        # examples nor add unrelated results to the fresh-profile assertions.
        for key in ("XDG_RUNTIME_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME",
                    "XDG_DATA_DIRS"):
            path = owned / key
            path.mkdir(mode=0o700)
            env[key] = str(path)
        if Path("/usr/share/glib-2.0/schemas/gschemas.compiled").is_file():
            env["GSETTINGS_SCHEMA_DIR"] = "/usr/share/glib-2.0/schemas"
        profiles = NATIVE["prepare_workspace"](owned, env, launch)
        prepare_remote_hosts(env, launch)
        provider, agent_turns = cleanup.enter_context(workbench_provider(env))
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        driver = NATIVE["Driver"](port)

        def spawn(*args):
            process = subprocess.Popen(args, env=env, cwd=owned, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(NATIVE["stop_driver"], process)
            return process

        # A failed assertion may leave the PTY open. Let the native supervisor
        # finish jsh's shutdown writes before TemporaryDirectory retires HOME.
        def wait_for_shell():
            path = owned / "pid-0"
            if path.exists() and path.stat().st_size:
                pid, started = NATIVE["shell_identity"](path)
                if started:
                    wait_for(lambda: NATIVE["birth"](pid) != started, "jsh survived application shutdown")

        cleanup.callback(wait_for_shell)
        spawn(binary, "--jterm-session-host")
        wait_for((owned / "workspace/run/host.sock").is_socket, "isolated session host did not start")
        child = spawn(executable, "--host=127.0.0.1", f"--port={port}")

        def ready():
            if child.poll() is not None:
                raise RuntimeError("WebKitWebDriver exited")
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        wait_for(ready, "loopback WebKitWebDriver not ready")
        cleanup.callback(driver.close)
        driver.open(binary, automatic=True)
        pid, started = exercise_shell(driver, owned)
        # Compare with the settled grid from the last stty probe, before
        # exercise_layout starts changing the window and tab strip size.
        exercise_bundled_workflows(driver)
        exercise_commands(driver)
        exercise_shell_agent(driver, owned, agent_turns)
        assert not provider[0], "Shell Agent unexpectedly triggered streaming Chat"
        exercise_shortcuts(driver, env)
        exercise_layout(driver)
        exercise_running(driver)
        exercise_cli(driver, env, profiles)
        exercise_drafts(driver)
        exercise_block_question(driver, provider)
        new_session(driver, "task")
        check(driver, """
            document.activeElement.id === 'native-repository' &&
            !document.querySelector('#native-consent').checked && document.querySelector('#native-start').disabled
        """, "the new task composer did not retain focus with consent off")
        back(driver)
        driver.click("#rail-files")
        check(driver, """
            document.querySelector('#terminal-tools').dataset.center === 'ssh-files' &&
            !document.querySelector('#files-filter').disabled
        """, "the Files rail did not load the local terminal directory")
        palette(driver, "/returned-example")
        check(driver, """
            document.activeElement.id === 'files-filter' && document.activeElement.value === 'returned-example'
        """, "the Files palette did not filter the current directory")
        back(driver)
        driver.type("#ime-input", "echo $$ > returned-pid" + ENTER)
        returned = owned / "returned-pid"
        wait_for(lambda: returned.exists() and returned.stat().st_size, "returning from tools lost terminal input")
        assert NATIVE["shell_identity"](returned) == (pid, started), "tools replaced the underlying terminal"
        exercise_remote_hosts(driver, owned, (pid, started))
        driver.close_terminal()
        wait_for(lambda: NATIVE["birth"](pid) != started, "the original jsh child survived Close")
        print(json.dumps({"native_workbench": True, "return_to_original_shell": True}), flush=True)
        exercise_first_remote(driver, owned)
        exercise_custom_shell(driver, owned)
        exercise_chat_reload(driver, provider)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, NATIVE["interrupted"])
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--jsh", type=Path, required=True)
    args = parser.parse_args()
    run(args.binary.resolve(strict=True), args.jsh.resolve(strict=True))
