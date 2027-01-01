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
import shlex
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
            return {interfaceSize:getComputedStyle(document.documentElement).fontSize,
                    fontSize:getComputedStyle(get('ime-input')).fontSize,
                    focus: document.activeElement.id, mode: get('active-pane').dataset.presentation,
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


def exercise_palette_navigation(driver):
    # Exercise the focused result buttons, including unavailable commands.
    # Navigation alone must never launch a command or edit the query.
    query = "#command-palette-query"
    result = "#command-palette-results button:focus"
    driver.type(query, "\ue00f")  # Page Down
    check(driver, """
        document.querySelector('#command-palette-results li:not(:first-child) button:focus') &&
        document.querySelector('#command-palette-query').value === ''
    """, "Page Down did not move focus into the palette results")
    driver.type(result, "\ue009\ue010\ue000")  # Ctrl+End
    check(driver, "!!document.querySelector('#command-palette-results li:last-child button:focus')",
          "Ctrl+End did not reach the last command")
    driver.type(result, "\ue011")  # Home
    check(driver, "!!document.querySelector('#command-palette-results li:first-child button:focus')",
          "Home did not return to the first command")
    driver.type(result, "\ue013")  # Up
    check(driver, "document.activeElement.id === 'command-palette-query'",
          "Up did not return to command search")


def exercise_commands(driver):
    # Native keyboard input must still work when returning from the palette,
    # the clear confirmation, a tab context menu and a detached tool.
    palette(driver, "@result-4")
    check(driver, """
        document.activeElement.id === 'command-history-query' && document.activeElement.value === 'result-4'
    """, "palette did not route the exact history query")
    check(driver, """
        document.querySelectorAll('#command-history-results button:first-child').length === 1 &&
        !document.querySelector('#command-history-here').disabled
    """, "the latest command and working directory were not available")
    driver.type("#command-history-query", "\ue009dou\ue000")
    check(driver, """
        document.querySelector('#command-history-here').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#command-history-unique').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#command-history-outcome').value === 'success' &&
        document.querySelectorAll('#command-history-results button:first-child').length === 1
    """, "combined history filters lost the current successful command")
    driver.click("#command-history-reset")
    driver.type("#command-history-query", "\ue009\ue010\ue000")
    check(driver, """
        document.activeElement === document.querySelector('#command-history-results li:last-child button')
    """, "Ctrl+End did not reach the last command")
    # A trip through the filters must retain the last record. Previously
    # Tab from Reset highlighted the first command and redirected Enter.
    driver.keys("\ue008", "\ue004")  # Shift+Tab
    check(driver, "document.activeElement.id === 'command-history-reset'",
          "history Tab navigation visited an unselected command")
    driver.keys("\ue004")  # Tab
    check(driver, """
        document.activeElement === document.querySelector('#command-history-results li:last-child button')
    """, "Tab changed the selected history record")
    driver.keys("\ue004")
    check(driver, """
        document.activeElement === document.querySelector('#command-history-results li:last-child .history-preview')
    """, "Tab skipped the selected history preview")
    driver.type("#command-history-results .history-preview:focus", "\ue009f\ue000")
    check(driver, "document.activeElement.id === 'command-history-query'", "Ctrl+F did not return to search")
    driver.type("#command-history-query", "cmd:result-3 exit:0 -is:failed")
    check(driver, """
        document.querySelectorAll('#command-history-results button:first-child').length === 1 &&
        document.querySelector('#command-history-results button:first-child').textContent.includes('result-3')
    """, "structured filters did not find the expected jsh command")
    driver.click("#command-history-results .history-preview")
    check(driver, """
        document.activeElement.id === 'command-history-detail' &&
        document.querySelector('#command-history-text').textContent ===
          document.querySelector('#command-history-results button:first-child').textContent &&
        document.querySelector('#command-history-location').textContent.startsWith('/') &&
        !document.querySelector('#command-history-copy').disabled
    """, "history preview did not show the original command and directory")
    driver.type("#command-history-detail", "\ue00c")
    check(driver, """
        document.activeElement === document.querySelector('#command-history-results .history-preview') &&
        !document.querySelector('#command-history-text').textContent &&
        !document.querySelector('#command-history-location').textContent
    """, "Escape did not restore Preview on the selected command and clear its detail")
    # Returning to an inspection button must never arm Insert on Enter.
    driver.keys(ENTER)
    check(driver, """
        document.activeElement.id === 'command-history-detail' &&
        document.querySelector('#command-history-text').textContent.includes('result-3')
    """, "Enter after leaving Preview did not inspect the same command")
    driver.click("#command-history-back")
    check(driver, "document.activeElement === document.querySelector('#command-history-results .history-preview')",
          "Back changed the history action")
    driver.type("#command-history-query", " exit:bad")
    check(driver, """
        document.querySelector('#command-history-query').getAttribute('aria-invalid') === 'true' &&
        !document.querySelector('#command-history-results button:first-child') &&
        document.querySelector('#command-history-form button[type=submit]').disabled
    """, "an invalid exit code left a stale command available for insertion")
    driver.keys("\ue00c")
    check(driver, """document.activeElement.id === 'command-history-query' && !document.activeElement.value""",
          "Escape did not clear the invalid history query")
    driver.keys("\ue00c")
    check(driver, """!document.querySelector('#command-history').open && document.activeElement.id === 'ime-input'""",
          "Escape in empty command search did not return to the prompt")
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
    exercise_palette_navigation(driver)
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
    palette(driver, "Show Codex CLI conversations")
    check(driver, """
        document.activeElement.id === 'library-query' && !document.activeElement.value &&
        document.querySelector('#library-kind').value === 'Cli' &&
        document.querySelector('#library-codex').getAttribute('aria-pressed') === 'true'
    """, "Codex palette action did not focus the scoped sidebar")
    rows(driver, 2)
    driver.click("#library-codex")
    check(driver, """
        !document.querySelector('#library-kind').value &&
        document.querySelector('#library-codex').getAttribute('aria-pressed') === 'false'
    """, "Codex scope did not restore the previous conversation type")
    rows(driver, 2)
    print(json.dumps({"palette_search": True, "tab_actions": True, "block_clear_and_undo": True}), flush=True)


def exercise_shell(driver, owned):
    check(driver, """
        location.protocol === 'tauri:' && location.hostname === 'localhost' &&
        document.querySelector('#fit-size').checked && document.activeElement.id === 'ime-input' &&
        document.querySelector('#active-pane').dataset.presentation === 'unified' &&
        document.querySelector('#terminal-unified-mode').getAttribute('aria-pressed') === 'true'
    """, "the default startup did not open a fitted jsh Unified prompt")
    readings = []
    identities = set()
    for number, (button, mode) in enumerate([(None, "unified"), ("#terminal-block-mode", "block"), (None, "block"),
                                            ("#terminal-shell-mode", "terminal"),
                                            ("#terminal-chat-toggle", "chat"),
                                            ("#terminal-unified-mode", "unified"),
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
    assert readings[1] == readings[2] == readings[-1], f"identical Block prompts changed the PTY grid {readings}"
    assert len(identities) == 1, "presentation changes replaced the live shell"
    identity = identities.pop()
    assert identity[1] and NATIVE["birth"](identity[0]) == identity[1]
    print(json.dumps({"same_jsh_across_modes": True, "pty_grids": readings}), flush=True)
    return identity


def exercise_early_input(driver, owned):
    """Deliver a full line before the new jsh has even entered raw mode."""
    launch = owned / "bin/jsh"
    actual = launch.resolve(strict=True)
    started, release = owned / "starting", owned / "start-editor"
    receipt = owned / "early-input"
    payload = "first-" + "abcdefghijklmnopqrstuvwxyz" * 3
    command = f"echo {payload} >> early-input"
    assert 64 < len(command) < 120
    launch.unlink()
    try:
        launch.write_text(
            '#!/bin/sh\n: > "$HOME/starting"\n'
            'while [ ! -e "$HOME/start-editor" ]; do sleep .01; done\n'
            # Simulate a slow startup file even after all keys have arrived.
            'sleep 1.25\n'
            'exec "$HOME/bin/real-editor" "$@"\n'
        )
        launch.chmod(0o700)
        (owned / "bin/real-editor").symlink_to(actual)
        driver.click("#terminal-new-jsh")
        wait_for(started.is_file, "the delayed editor did not start")
        check(driver, """
            document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
            document.activeElement.id === 'ime-input' && !document.querySelector('#input').disabled &&
            document.querySelector('#active-pane').dataset.chatSurface !== 'prompt'
        """, "the second PTY was not writable before its first prompt")
        driver.type("#ime-input", command + ENTER)
        assert not receipt.exists()
        assert not driver.execute("return document.querySelector('#input').disabled"), "keyup exhausted the input queue"
        release.touch()
        check(driver, """
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            document.querySelector('#command-block-list .command-block:only-child code')?.textContent === arguments[0]
        """, "the first line did not reach the editor intact", command)
        assert receipt.read_text() == payload + "\n"
        driver.click("#terminal-close-tab")
        check(driver, """
            document.querySelector('#terminal-close-review').open ||
            document.querySelector('#workspace-group-tab-list').childElementCount === 1
        """, "the startup test could not close its second terminal")
        if driver.execute("return document.querySelector('#terminal-close-review').open"):
            assert driver.execute("return document.activeElement.id === 'terminal-close-cancel'")
            driver.click("#terminal-close-confirm")
        check(driver, """
            document.querySelector('#workspace-group-tab-list').childElementCount === 1 &&
            document.activeElement.id === 'ime-input'
        """, "the original terminal did not return after the startup test")
    finally:
        release.touch(exist_ok=True)
        launch.unlink(missing_ok=True)
        launch.symlink_to(actual)
    print(json.dumps({"input_before_prompt": len(command) + 1, "submitted_once": True}), flush=True)


def answer_command_review(driver, *keys):
    answer_native_dialog(driver, "Review one local command", *keys)


def answer_native_dialog(driver, title, *keys):
    def window():
        found = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", f"^{title}$"],
                               capture_output=True, timeout=3, text=True)
        return found.stdout.strip() if found.returncode == 0 else None

    modal = wait_for(window, f"{title} did not appear")
    assert modal.isdecimal()
    parent = subprocess.check_output(
        ["xdotool", "search", "--onlyvisible", "--name", "^Aether$"], text=True, timeout=4).strip()
    assert parent.isdecimal()
    assert subprocess.check_output(["xdotool", "getwindowpid", modal]) == \
        subprocess.check_output(["xdotool", "getwindowpid", parent])
    subprocess.run(["xdotool", "windowfocus", "--sync", modal, "key", "--clearmodifiers", "--delay", "40", *keys],
                   check=True, timeout=6)
    wait_for(lambda: not window(), f"{title} did not close")
    # Bare Xvfb has no window manager to restore X focus after the
    # modal closes. Return it to the same process, never a DOM node.
    if not driver.execute("return document.hasFocus()"):
        subprocess.run(["xdotool", "windowfocus", "--sync", parent], check=True, timeout=4)


def exercise_command_rerun(driver):
    if not shutil.which("xdotool"):
        return
    line = "echo reviewed-history-example"
    driver.type("#ime-input", line + ENTER)

    def done(count):
        check(driver, """
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            [...document.querySelectorAll('#command-block-list code')].filter(el=>el.textContent === arguments[0])
              .length === arguments[1] && document.querySelector('#command-block-list .command-block:last-child code')
              ?.textContent === arguments[0]
        """, "expected an exact count of the reviewed command", line, count)

    done(1)
    summary = '#command-block-list .command-block:last-child summary'
    driver.type("#ime-input", "\ue009\ue013\ue000")
    check(driver, "document.activeElement === document.querySelector(arguments[0])",
          "Ctrl+Up did not focus the newest command", summary)
    driver.type(summary, "\ue009" + ENTER + "\ue000")
    answer_command_review(driver, "Return")
    check(driver, "document.querySelector('#command-block-status').textContent.includes('Cancelled')",
          "the native default action did not cancel rerun")
    done(1)
    driver.click('#command-block-list .command-block:last-child .command-block-inspect')
    driver.click('#command-block-list .command-block:last-child .command-block-rerun')
    answer_command_review(driver, "Tab", "space")
    done(2)
    driver.type("#ime-input", "\ue009\ue013\ue000")
    check(driver, "document.activeElement === document.querySelector(arguments[0])",
          "the reviewed command was not selectable", summary)
    check(driver, """
        !document.querySelector('#block-compare').hidden &&
        document.querySelector('#block-compare').title.includes('previous run')
    """, "the nearest run in the same folder was unavailable")
    driver.click('#block-compare')
    check(driver, """
        document.activeElement.id === 'command-review-diff' &&
        document.querySelector('#command-review-metadata').textContent.split(arguments[0]).length === 3 &&
        document.querySelector('#command-review-outcomes').textContent.split('Exit 0').length === 3
    """, "the compared command identity or outcome was missing", line)
    driver.click('#command-review-outcomes')
    driver.click('#command-review-report')
    check(driver, "document.querySelector('#command-review-status').textContent === 'Report copied.'",
          "the repeated command comparison report was not copied")
    if shutil.which("xclip"):
        report = subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4).decode()
        assert report.count(line) == 2 and report.count("Source   shell reported") == 2, report
        assert "Folder   unknown" not in report and report.count("Revision ") == 2, report
    driver.click('#command-review-close')
    done(2)
    driver.type(summary, "e")
    check(driver, "document.activeElement.id === 'ime-input'", "typing did not return to the prompt")
    driver.type("#ime-input", "cho continued-at-prompt" + ENTER)
    check(driver, """
        document.querySelector('#command-block-list .command-block:last-child code')
        ?.textContent === 'echo continued-at-prompt' &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt'
    """, "the first character typed on a selected heading was lost or duplicated")
    print(json.dumps({"history_rerun": "cancel then submit once", "type_returns_to_prompt": True,
                      "repeated_run": "same folder, two commands and complete metadata"}), flush=True)


def exercise_command_correction(driver):
    if not shutil.which("xdotool") or not shutil.which("git"):
        return
    driver.type("#ime-input", "git statsu" + ENTER)
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#command-block-list .command-block:last-child code')?.textContent === 'git statsu' &&
        !!document.querySelector('#command-block-list .command-block:last-child .command-block-correction')
    """, "the failed git typo was not reviewable")
    driver.type("#ime-input", "\ue009\ue00ax\ue000")
    check(driver, """document.querySelector('#command-correction').open &&
        document.querySelector('#command-correction-original').textContent === 'git statsu' &&
        document.querySelector('#command-correction-request').disabled &&
        !document.querySelector('#command-correction-share').checked""", "correction opt-in or source changed")
    driver.click('#command-correction-enabled')
    driver.click('#command-correction-request')
    check(driver, """document.querySelector('#command-correction-draft').value === 'git status' &&
        !document.querySelector('#command-correction-confirm').disabled""", "local command suggestion was unavailable")
    driver.clear('#command-correction-draft')
    driver.type('#command-correction-draft', "git --version")
    check(driver, "!document.querySelector('#command-correction-confirm').disabled",
          "the edited correction was not validated")
    driver.click('#command-correction-confirm')
    answer_command_review(driver, 'Return')
    check(driver, """document.querySelector('#command-correction-status').textContent.includes('Cancelled') &&
        document.querySelector('#command-correction-draft').value === 'git --version' &&
        !document.querySelector('#command-correction-insert').disabled &&
        document.querySelector('#command-block-list .command-block:last-child code').textContent === 'git statsu'""",
        "default cancellation wrote to the PTY or discarded the draft")
    driver.click('#command-correction-confirm')
    answer_command_review(driver, 'Tab', 'space')
    check(driver, """document.querySelector('#command-correction-status').textContent.includes('submitted once') &&
        document.querySelector('#command-correction-confirm').disabled &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        [...document.querySelectorAll('#command-block-list code')].filter(el=>el.textContent === 'git --version').length === 1 &&
        document.querySelector('#command-block-list .command-block:last-child').textContent.includes('git version')""",
        "the exact edited correction was not submitted once")
    driver.click('#command-correction-enabled')
    driver.click('#command-correction-close')
    print(json.dumps({"local_correction_no_provider": True, "edited_confirm_cancel_run_once": True}), flush=True)


def exercise_unified(driver, owned, original):
    """Drive the same live shell through long output, filters and a parked-pane jump."""
    driver.click("#terminal-unified-mode")
    cards = "#command-block-list .command-block"

    def run(command):
        driver.type("#ime-input", command + ENTER)
        check(driver, """
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            document.querySelector('#command-block-list .command-block:last-child code')?.textContent === arguments[0]
        """, "command was not retained", command)

    first = r"printf '\360\237\247\252\346\226\207 first-%s\n' only"
    run(first)
    run("echo './work/main.rs:7:2: https://example.test/a_(b)?v=1 ./work/main.rs:7:2'")
    exercise_quick_select(driver)
    run(r"printf '\360\237\247\252\346\226\207 Needle needle NEEDLE\n'")
    exercise_match_preview(driver)
    run("/bin/sh -c 'exit 143'")
    run("/bin/sh -c 'exit 148'")
    check(driver, """document.querySelector('.command-block[data-outcome=interrupted] .command-block-outcome')
        ?.textContent.includes('143') && document.querySelector('.command-block[data-outcome=suspended] .command-block-outcome')
        ?.textContent.includes('148')""", "signal outcomes lost the raw exit code")
    run("false")
    run("sleep 1.15")
    run("seq 1 80")
    check(driver, """
        ((output) => output && output.clientHeight >= output.scrollHeight - 1 &&
          output.clientHeight > document.querySelector('#command-block-list').clientHeight)
          (document.querySelector('#command-block-list .command-block:last-child pre'))
    """, "long Unified output was clipped by a nested viewport")
    exercise_line_filter(driver)
    for number in range(7):
        run(f"echo retention-{number}")
    check(driver, """
        document.querySelectorAll(arguments[0]).length > 8 &&
        Array.from(document.querySelectorAll(arguments[0] + ' code')).some(node => node.textContent === arguments[1])
    """, "an older live command was dropped", cards, first)
    if driver.execute("return !document.querySelector('#block-live').hidden"):
        driver.click("#block-live")
    check(driver, "document.querySelector('#block-newer').disabled", "Live incorrectly wrapped to the oldest command")
    driver.click("#block-older")
    check(driver, """document.querySelector('.command-block[data-current=true] code')?.textContent === 'echo retention-6'
        && !document.querySelector('#block-newer').disabled""", "Previous did not select the newest retained command")
    driver.click("#block-newer")
    check(driver, """!document.querySelector('.command-block[data-current=true]') &&
        document.querySelector('#block-newer').disabled && document.activeElement.id === 'ime-input'""",
        "Next did not return to the same live shell")
    for kind, expected in (("slow", "sleep 1.15"), ("failed", "false")):
        driver.click(f'#block-filter option[value="{kind}"]')
        check(driver, """
            Array.from(document.querySelectorAll(arguments[0] + ':not([hidden]) code'))
              .some(item => item.textContent === arguments[1]) &&
            !Array.from(document.querySelectorAll(arguments[0] + ':not([hidden]) code'))
              .some(item => item.textContent === arguments[2])
        """, "outcome or duration filter was not applied", cards, expected, first)
    assert not driver.execute("""return document.querySelector(
        '.command-block:is([data-outcome=interrupted],[data-outcome=suspended]):not([hidden])') !== null""")
    driver.click("#block-live")
    exercise_command_timeline(driver)
    exercise_command_regions(driver)
    driver.click("#terminal-new-jsh")
    check(driver, """
        document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt'
    """, "a second integrated tab was not attached")
    receipt = owned / "private-tab-pid"
    run('echo private-sample; echo $$ > "$HOME/private-tab-pid"')
    wait_for(lambda: receipt.exists() and receipt.stat().st_size, "the private shell did not report its PID")
    private = NATIVE["shell_identity"](receipt)
    assert private[1] and private != original
    driver.click("#pane-menu > summary")
    driver.click("#workspace-group-private-title")
    check(driver, """
        document.querySelector('#workspace-group-private-title').getAttribute('aria-pressed') === 'true'
    """, "title privacy was not enabled")
    if driver.execute("return document.querySelector('#pane-menu').open"):
        driver.click("#pane-menu > summary")
    driver.click("#block-workspace")
    check(driver, """
        document.querySelector('#workspace-block-status').textContent.includes('1 pane.') &&
        document.querySelector('#workspace-block-pane').options.length === 2 &&
        !document.querySelector('#workspace-block-results').textContent.includes('private-sample')
    """, "a private tab leaked into the workspace picker")
    driver.click('#workspace-block-pane option[value="1"]')
    driver.type("#workspace-block-query", "first-only")
    check(driver, """
        document.querySelectorAll('#workspace-block-results li').length === 1 &&
        document.querySelector('#workspace-block-pane').value === '1' &&
        document.querySelector('#workspace-block-results mark')?.textContent === 'first-only' &&
        document.querySelector('#workspace-block-results li').textContent.includes('🧪文')
    """, "the output of the parked shell was not searchable")
    driver.keys("\ue009", "l")
    check(driver, "document.activeElement.id === 'workspace-block-filter'", "Ctrl+L missed the result filter")
    driver.type("#workspace-block-filter", "exit:1")
    check(driver, """
        !document.querySelector('#workspace-block-results li') &&
        document.querySelector('#workspace-block-query').value === 'first-only'
    """, "the local result filter should hide successful commands without replacing the search")
    driver.keys("\ue00c")
    check(driver, """
        document.querySelector('#workspace-block-search').open &&
        document.activeElement.id === 'workspace-block-filter' && !document.activeElement.value &&
        document.querySelector('#workspace-block-query').value === 'first-only' &&
        document.querySelectorAll('#workspace-block-results li').length === 1
    """, "Escape did not clear just the local workspace filter")
    driver.keys("\ue009", "l")
    driver.type("#workspace-block-filter", "cmd:printf exit:0")
    check(driver, """
        document.querySelector('#workspace-block-results mark')?.textContent === 'first-only' &&
        !document.querySelector('#workspace-block-results').textContent.includes('private-sample')
    """, "the filtered output from the public pane was not restored")
    driver.type("#workspace-block-filter", ENTER)
    check(driver, """
        !document.querySelector('#workspace-block-search').open &&
        document.querySelector('#active-pane').dataset.presentation === 'unified' &&
        document.querySelector('.command-block[data-current=true] code')?.textContent === arguments[0] &&
        getSelection().toString() === 'first-only' && document.activeElement.tagName === 'PRE'
    """, "the exact parked output and UTF-16 selection were not restored", first)
    driver.click("#block-live")
    palette(driver, "!retention-6")
    check(driver, """
        document.querySelector('#workspace-block-results mark')?.textContent === 'retention-6'
    """, "the palette did not open workspace command search")
    driver.type("#workspace-block-query", "\ue00c")
    driver.click("#workspace-group-tab-list button:last-child")
    check(driver, """
        document.querySelector('#workspace-group-private-title').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#workspace-group-tab-list button:last-child').getAttribute('aria-current') === 'true' &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        !document.querySelector('#input').disabled &&
        !document.querySelector('#terminal-close-tab').disabled
    """, "the temporary tab did not reactivate")
    close_added_tab(driver, private, original, original_mode="unified", allow_review=False)
    exercise_command_rerun(driver)
    exercise_command_correction(driver)
    driver.click("#terminal-block-mode")
    check(driver, """
        document.querySelector('#active-pane').dataset.presentation === 'block' &&
        document.querySelector('#command-block-list textarea') && document.activeElement.id === 'ime-input'
    """, "the Block view did not recover its original output controls")
    print(json.dumps({"unified_history": True, "live_retention_over_eight": True, "elapsed_filter": True,
                      "workspace_search_privacy": True, "parked_utf16_output_jump": True}), flush=True)


def exercise_line_filter(driver):
    """Keep / invert a line subset with context and preserve the original capture."""
    selector = "#command-block-list .command-block:last-child"
    original = driver.execute("return document.querySelector(arguments[0]+' pre').textContent", [selector])
    driver.click(selector + " summary")
    chord = "\ue00a\ue008f\ue000"
    driver.type(selector + " summary", chord)
    check(driver, """document.activeElement.id === 'block-lines-query' &&
        document.querySelector('#block-lines-status').textContent.includes('80 of 80')""",
        "Alt+Shift+F did not filter the current output")
    driver.click("#block-lines-regex")
    driver.type("#block-lines-query", "^1[0-2]$")
    check(driver, """document.querySelector('#block-lines-result').textContent === arguments[0]""",
          "the output regex matched the wrong lines", "10\n11\n12\n")
    driver.click("#block-lines-drop")
    check(driver, """document.querySelector('#block-lines-status').textContent.includes('77 of 80')""",
          "inverting the output filter failed")
    driver.click("#block-lines-drop")
    driver.click('#block-lines-context option[value="1"]')
    expected = "9\n10\n11\n12\n13\n"
    check(driver, """document.querySelector('#block-lines-result').textContent === arguments[0] &&
        !document.querySelector('#block-lines-copy').disabled""", "line context was duplicated", expected)
    driver.click("#block-lines-numbers")
    check(driver, """document.querySelector('#block-lines-result').textContent === arguments[0]""",
          "line numbers lost the original offsets or context", " 9- 9\n10: 10\n11: 11\n12: 12\n13- 13\n")
    driver.click("#block-lines-copy")
    check(driver, """document.querySelector('#block-lines-status').textContent === 'Copied 5 lines.'""",
          "the filtered clipboard write did not finish")
    if shutil.which("xclip"):
        assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == expected.encode()
    driver.click("#block-lines-query")
    driver.keys("\ue008", "\ue033")  # Shift+F3 starts at the last kept line.
    check(driver, """document.activeElement.id === 'block-lines-query' &&
        document.querySelector('#block-lines-position').textContent === 'Line 12 · 3 / 3'""",
        "reverse navigation included context or lost the query")
    driver.keys("\ue033")
    check(driver, """document.querySelector('#block-lines-position').textContent === 'Line 10 · 1 / 3'""",
          "F3 did not wrap to the first kept line")
    driver.click("#block-lines-next")
    driver.keys("\ue009", "f")
    check(driver, """document.activeElement.id === 'block-lines-query' &&
        document.activeElement.selectionStart === 0 &&
        document.activeElement.selectionEnd === document.activeElement.value.length""",
        "Ctrl+F did not select the output filter")
    for key, label in [("\ue010", "Line 12 · 3 / 3"), ("\ue011", "Line 10 · 1 / 3")]:
        driver.keys("\ue009", key)
        check(driver, """document.querySelector('#block-lines-position').textContent === arguments[0]""",
              "Ctrl+End/Home did not skip context at the boundary", label)
    driver.keys("\ue033")
    driver.click("#block-lines-numbers")
    check(driver, """document.querySelector('#block-lines-position').textContent === 'Line 11 · 2 / 3' &&
        document.querySelector('#block-lines-result').textContent === arguments[0]""",
        "removing line numbers lost the selected output line", expected)
    driver.keys("\ue00a", ENTER)  # Alt+Enter rechecks the retained source.
    check(driver, """document.querySelector('#block-lines-form').hidden &&
        document.activeElement === document.querySelector(arguments[0]+' pre') &&
        getSelection().toString() === '11' && document.activeElement.textContent === arguments[1]""",
        "the output filter did not select the original line", selector, original)
    driver.keys("\ue00a", "\ue008", "f")
    check(driver, """document.activeElement.id === 'block-lines-query' &&
        document.querySelector('#block-lines-result').textContent === arguments[0]""",
        "the filter draft was lost after opening the original line", expected)
    driver.type("#block-lines-query", "\ue00c")
    check(driver, """document.activeElement.id === 'ime-input' &&
        document.querySelector('#block-lines-form').hidden &&
        document.querySelector(arguments[0]+' pre').textContent === arguments[1]""",
        "Escape failed to return focus and the exact original output", selector, original)
    driver.type("#ime-input", chord)
    check(driver, """document.querySelector('#block-lines-result').textContent === arguments[0]""",
          "the pane lost its filter draft", expected)
    driver.type("#block-lines-query", "[")
    check(driver, """document.querySelector('#block-lines-status').textContent.includes('Invalid regular expression')
        && document.querySelector('#block-lines-copy').disabled""", "invalid regex retained a stale copy action")
    driver.type("#block-lines-query", chord)
    check(driver, "document.activeElement.id === 'ime-input'", "Alt+Shift+F did not close the filter")
    driver.click("#block-live")
    print(json.dumps({"command_line_filter": True, "regex_invert_context_and_clipboard": True,
                      "filtered_line_navigation_and_jump": True}), flush=True)


def exercise_match_preview(driver):
    driver.click("#block-find")
    check(driver, "document.activeElement.id === 'command-block-query'", "command search did not open")
    driver.click("#command-block-scope option[value=output]")
    driver.type("#command-block-query", "needle")
    check(driver, """document.querySelectorAll('#command-block-matches .command-block-match').length === 3 &&
          !document.querySelector('#command-block-preview').disabled""", "repeated matches were reduced")
    driver.click("#command-block-preview")
    for i, word in enumerate(("Needle", "needle", "NEEDLE")):
        if i:
            driver.click("#block-preview-next")
        check(driver, """
            document.querySelector('#block-preview').open &&
            document.querySelectorAll('#block-preview-text mark').length === 3 &&
            document.querySelector('#block-preview-text mark[aria-current]')?.textContent === arguments[0] &&
            document.querySelector('#block-preview-status').textContent.includes('Column '+arguments[1]) &&
            document.getSelection().isCollapsed
        """, "preview did not isolate the exact occurrence", word, 4 + 7*i)
    for key, word in (("\ue011", "Needle"), ("\ue010", "NEEDLE")):
        driver.type("#block-preview-text", key)
        check(driver, """document.querySelector('#block-preview-text mark[aria-current]')?.textContent === arguments[0] &&
              document.querySelector('#block-preview-group-next').disabled &&
              document.getSelection().isCollapsed""", "Home or End lost the frozen output", word)
    driver.click("#block-preview-show")
    check(driver, """!document.querySelector('#block-preview').open &&
          document.getSelection().toString() === 'NEEDLE'""", "revealing a preview selected the wrong occurrence")
    driver.click("#block-find")
    check(driver, "document.activeElement.id === 'ime-input'", "search retained the keyboard")
    print(json.dumps({"same_line_preview": True}), flush=True)


def exercise_quick_select(driver):
    """Use a frozen, local snapshot. Filtering never invokes a provider or the shell."""
    before = driver.execute("return document.querySelectorAll('#command-block-list .command-block').length")
    driver.type("#ime-input", "\ue009\ue008 \ue000")
    check(driver, """document.activeElement.id === 'quick-select-query' &&
          [...document.querySelectorAll('#quick-select-items code')].filter(row =>
            row.textContent === './work/main.rs:7:2').length === 1""", "Quick Select did not open or deduplicate")
    driver.type("#quick-select-query", "?v")
    check(driver, """document.querySelectorAll('#quick-select-items li').length === 1 &&
          document.querySelector('#quick-select-detail').textContent === 'https://example.test/a_(b)?v=1'""",
          "the local URL filter changed the matched value")
    driver.click("#quick-select-items li i")
    check(driver, """document.activeElement.id === 'quick-select-query' &&
          document.querySelector('#quick-select-items li').getAttribute('aria-selected') === 'true' &&
          !document.querySelector('#quick-select-review').hidden""", "marking a URL copied it or lost focus")
    driver.click("#quick-select-review")
    check(driver, """document.querySelector('#quick-select-query').value === 'is:marked' &&
          document.querySelectorAll('#quick-select-items li').length === 1""", "marked review widened the result")
    driver.type("#quick-select-query", "\ue00a1\ue000")
    check(driver, """!document.querySelector('#quick-select').open && document.activeElement.id === 'ime-input' &&
          document.querySelectorAll('#command-block-list .command-block').length === arguments[0] &&
          document.querySelector('#status').textContent.toLowerCase().includes('copied url')""",
          "the Quick Select copy did not restore the unchanged shell", before)
    if shutil.which("xclip"):
        assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == \
            b"https://example.test/a_(b)?v=1"
    print(json.dumps({"quick_select": True}), flush=True)


def exercise_command_timeline(driver):
    """Reverse-drag the latest pair and compare exactly those retained outputs."""
    check(driver, """
        document.querySelectorAll('#block-timeline span').length > 8 &&
        document.querySelector('#block-timeline [data-outcome=failed]') &&
        document.querySelector('#block-timeline [data-slow=true]')
    """, "the timeline lost command outcomes or elapsed times")
    start, end = driver.execute("""
        const nodes = document.querySelectorAll('#block-timeline span');
        return [nodes[nodes.length-1], nodes[nodes.length-2]].map(node => {
            const r = node.getBoundingClientRect();
            return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
        });
    """)
    driver.command("POST", "/actions", {"actions": [{
        "type": "pointer", "id": "timeline", "parameters": {"pointerType": "mouse"},
        "actions": [
            {"type": "pointerMove", "duration": 0, **start}, {"type": "pointerDown", "button": 0},
            {"type": "pointerMove", "duration": 80, **end}, {"type": "pointerUp", "button": 0},
        ],
    }]})
    check(driver, """
        document.querySelectorAll('#block-timeline [data-included=true]').length === 2 &&
        !document.querySelector('#block-compare').disabled &&
        !document.querySelector('#block-copy-command').disabled
    """, "a reverse drag did not select both retained commands")
    driver.click("#block-copy-command")
    check(driver, "document.querySelector('#status').textContent.includes('2 commands copied.')",
          "the copy receipt did not confirm both commands")
    if shutil.which("xclip"):
        assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == \
            b"echo retention-5\necho retention-6"
    driver.click("#block-compare")
    check(driver, """
        document.activeElement.id === 'command-review-diff' &&
        document.querySelector('.diff-removed')?.textContent.trim() === '-retention-5' &&
        document.querySelector('.diff-added')?.textContent.trim() === '+retention-6' &&
        document.querySelector('#command-review-diff').getBoundingClientRect().bottom <=
          document.querySelector('#ime-input').getBoundingClientRect().top
    """, "the quick comparison was obscured, reversed or incomplete")
    driver.click("#command-review-next")
    check(driver, """
        document.querySelector('#command-review-position').textContent.startsWith('1 / 1') &&
        document.querySelector('.diff-removed')?.dataset.current === 'true' &&
        document.querySelector('.diff-added')?.dataset.current === 'true'
    """, "the changed retention lines were not highlighted together")
    driver.click("#command-review-source")
    check(driver, """
        !document.querySelector('#command-review-outputs').hidden &&
        document.querySelector('#command-review-left').textContent.trim() === 'retention-5' &&
        document.querySelector('#command-review-right').textContent.trim() === 'retention-6'
    """, "the original retained output pair changed")
    driver.type("#command-review-query", "retention-")
    check(driver, "document.querySelector('#command-review-matches').textContent.startsWith('1 / 2 · Before ')",
          "comparison search did not start in the earlier capture")
    driver.type("#command-review-query", "\ue033")  # F3
    check(driver, """
        document.querySelector('#command-review-matches').textContent.startsWith('2 / 2 · After ') &&
        document.querySelector('#command-review-position').textContent.startsWith('1 / 1') &&
        document.querySelector('#command-review-right').textContent.trim() === 'retention-6'
    """, "comparison search did not reach the later capture with its change intact")
    driver.click("#command-review-close")
    driver.click("#block-remove")
    check(driver, """document.activeElement.id === 'block-clear-cancel' &&
        document.querySelector('#block-clear-preview').textContent.includes('echo retention-5') &&
        document.querySelector('#block-clear-preview').textContent.includes('echo retention-6')""",
        "removal did not show both selected commands before confirmation")
    driver.click("#block-clear-cancel")
    driver.click("#block-remove")
    driver.click("#block-clear-confirm")
    check(driver, """!document.querySelector('#block-undo').disabled &&
        document.querySelector('#command-block-list .command-block:last-child code')?.textContent === 'echo retention-4'""",
        "removing a range affected an adjacent record")
    driver.click("#block-undo")
    check(driver, """document.querySelector('#command-block-list .command-block:last-child code')?.textContent ===
        'echo retention-6' && document.querySelector('#block-undo').hidden""",
        "undo did not restore the removed records")
    if driver.execute("return !document.querySelector('#block-live').hidden"):
        driver.click("#block-live")
    check(driver, "document.activeElement.id === 'ime-input' && !document.querySelector('#command-block-tools').open",
          "the live prompt did not recover after comparing output")
    print(json.dumps({"timeline_select_copy_compare": True, "remove_and_undo": True}), flush=True)


def exercise_replace_selection(driver):
    """Only explicit Copy and Insert may affect the clipboard or original prompt."""
    original = "echo retention-5\nretention-5\necho retention-6\nretention-6\n"
    expected = original.replace("retention-", "中文-")
    driver.type("#block-copy-regions", "\ue009\ue00ar\ue000")
    check(driver, """document.activeElement.id === 'replace-find' &&
        document.querySelector('#replace-original').textContent === arguments[0]""",
        "selection shortcut did not freeze the exact regions", original)
    driver.click("#replace-regex")
    driver.type("#replace-find", "retention-([56])")
    driver.type("#replace-value", "中文-$1")
    check(driver, """document.querySelector('#replace-result').textContent === arguments[0] &&
        document.querySelectorAll('#replace-result mark').length === 4 &&
        document.querySelector('#replace-insert').disabled""", "invalid multiline preview", expected)
    driver.click("#replace-next")
    check(driver, "document.querySelector('#replace-status').textContent.includes('2 / 4')",
          "change navigation did not advance")
    driver.type("#replace-skip", ENTER)
    partial = "echo 中文-5\nretention-5\necho 中文-6\n中文-6\n"
    check(driver, """document.querySelector('#replace-original').textContent === arguments[0] &&
        document.querySelector('#replace-result').textContent === arguments[1] &&
        document.querySelector('#replace-result mark[aria-current][data-skipped]')?.textContent === 'retention-5' &&
        document.querySelector('#replace-insert').disabled""",
        "skipping one capture changed the wrong occurrence", original, partial)
    driver.type("#replace-reset", ENTER)
    check(driver, """document.querySelector('#replace-result').textContent === arguments[0] &&
        document.querySelector('#replace-reset').disabled""", "could not restore skipped changes", expected)
    driver.click("#replace-copy")
    check(driver, "document.querySelector('#replace-status').textContent.includes('copied')", "no copy receipt")
    if shutil.which("xclip"):
        assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == expected.encode()
    driver.clear("#replace-find")
    driver.type("#replace-find", "(")
    check(driver, """document.querySelector('#replace-copy').disabled &&
        document.querySelector('#replace-status').textContent.includes('Invalid regular expression')""",
        "an invalid expression retained a usable result")
    driver.clear("#replace-find")
    driver.type("#replace-find", r"(?s)\A.+\z")
    driver.clear("#replace-value")
    driver.type("#replace-value", "echo local")
    check(driver, """document.querySelector('#replace-result').textContent === 'echo local' &&
        !document.querySelector('#replace-insert').disabled""", "the clean prompt cannot accept the reviewed line")
    driver.click("#replace-insert")
    check(driver, """!document.querySelector('#selection-replace').open && document.activeElement.id === 'ime-input' &&
        document.querySelector('.command-block:last-child code').textContent === 'echo retention-6'""",
        "insertion submitted a command or changed the source")
    driver.type("#ime-input", "-edit" + ENTER)
    check(driver, """document.querySelector('.command-block:last-child code')?.textContent === 'echo local-edit' &&
        document.querySelector('.command-block:nth-last-child(2) code')?.textContent === 'echo retention-6' &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt'""",
        "insertion did not remain editable")
    print(json.dumps({"replace_frozen_selection": True, "multiline_copy_only": True, "editable_result": True}), flush=True)


def exercise_command_regions(driver):
    """Keep structural copy independent of the earlier timeline selection."""
    for mode, output in (("unified", "pre"), ("block", "textarea")):
        if mode == "block":
            driver.click("#terminal-block-mode")
        check(driver, """document.querySelector('#active-pane').dataset.presentation === arguments[0] &&
              document.querySelector('.command-block:last-child ' + arguments[1])""",
              "the command output changed surface", mode, output)
        start, end = driver.execute("""
            const nodes = [document.querySelector('.command-block:last-child ' + arguments[0]),
                           document.querySelector('.command-block:nth-last-child(2) code')];
            return nodes.map(node => {
                const r = node.getBoundingClientRect();
                return {x:Math.round(r.left+25),y:Math.round(r.top+r.height/2)};
            });
        """, [output])
        driver.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "regions", "parameters": {"pointerType": "mouse"},
            "actions": [
                {"type": "pointerMove", "duration": 0, **start}, {"type": "pointerDown", "button": 0},
                {"type": "pointerMove", "duration": 120, **end}, {"type": "pointerUp", "button": 0},
            ],
        }]})
        check(driver, """
            document.querySelectorAll('[data-region-selected]').length === 4 &&
            !document.querySelector('#block-region-controls').hidden &&
            document.activeElement.id === 'command-block-list'
        """, "a reverse drag did not select the four text surfaces")
        driver.click("#block-copy-regions")
        check(driver, """document.querySelector('#status').textContent.includes('4 regions copied.') &&
              !document.querySelector('#block-copy-regions').disabled""", "region copy was not confirmed")
        if shutil.which("xclip"):
            assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == \
                b"echo retention-5\nretention-5\necho retention-6\nretention-6\n"
        if mode == "block":
            exercise_replace_selection(driver)
        else:
            driver.click("#block-clear-regions")
        check(driver, "!document.querySelector('[data-region-selected]')", "region selection was not cleared")
    driver.click("#terminal-unified-mode")
    print(json.dumps({"command_region_copy": ["unified", "block"]}), flush=True)


def exercise_pane_drag(driver, owned):
    """Reorder, preview, cancel, merge and park the same running PTYs."""
    first = "#workspace-group-tab-list button:first-child"
    last = "#workspace-group-tab-list button:last-child"
    down, up = ({"type": kind, "button": 0} for kind in ("pointerDown", "pointerUp"))

    def point(selector, x=.5, duration=0, y=.5):
        coords = driver.execute("""
            const r = document.querySelector(arguments[0]).getBoundingClientRect();
            return {x:Math.round(r.left+r.width*arguments[1]), y:Math.round(r.top+r.height*arguments[2])};
        """, [selector, x, y])
        return {"type": "pointerMove", "duration": duration, **coords}

    def drag(*actions):
        driver.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "pane-drag", "parameters": {"pointerType": "mouse"},
            "actions": actions,
        }]})

    def current(selector):
        check(driver, """
            document.querySelectorAll('#workspace-group-tab-list button').length === 2 &&
            document.querySelector(arguments[0]).getAttribute('aria-current') === 'true' &&
            !document.querySelector(arguments[0]).disabled &&
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            !document.querySelector('#pane-drag-preview')
        """, "drag disturbed the active group", selector)

    def preview(source, target):
        drag(point(source), down, point(target, .45, 80))
        check(driver, """
            !!document.querySelector('#pane-drag-preview > div') &&
            document.querySelector(arguments[0]).getAttribute('aria-current') === 'true' &&
            document.querySelector(arguments[1]).dataset.previewGroup === 'shown'
        """, "hover failed or silently switched terminals", source, target)

    def identity(name):
        pid = owned / name
        driver.type("#ime-input", f"echo $$ > {name}" + ENTER)
        wait_for(lambda: pid.exists() and pid.stat().st_size, "no PID from the active shell")
        # The command card can paint before the last key receipt. Both pane
        # capture and Close reject the gesture while that input is in flight.
        check(driver, """
            !document.querySelector('#input').disabled &&
            !document.querySelector('#terminal-close-tab').disabled &&
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            document.querySelector('#command-block-list .command-block:last-child code')?.textContent === arguments[0]
        """, "pane did not settle after " + name, "echo $$ > " + name)
        return NATIVE["shell_identity"](pid)

    original = NATIVE["shell_identity"](owned / "pid-0")
    driver.click("#terminal-new-jsh")
    current(last)
    other = identity("drag-before")
    assert other != original
    preview(last, first)
    drag(point("#pane-drag-preview", .5, 80), up)
    current(last)
    check(driver, "document.activeElement.id === 'ime-input'", "drag cancellation stole terminal input focus")
    drag(point(last), down, point(first, .5, 80, .2), up)
    current(first)
    preview(first, last)
    drag(point("#pane-drag-preview", .07, 80), up)
    check(driver, """
        document.querySelector('#workspace-group-tab-list').childElementCount === 1 &&
        document.querySelector('#terminal-panes').dataset.nested === 'true' &&
        !document.querySelector('#focus-preview-pane-1').disabled &&
        document.querySelector('#preview-pane-1').getBoundingClientRect().right <=
          document.querySelector('#active-pane').getBoundingClientRect().left + 1
    """, "a left-edge drop did not retain both running panes in the requested order")
    assert identity("drag-destination") == original
    drag(point("#focus-preview-pane-1"), down, point("#workspace-group-tabs", .8, 100))
    check(driver, "document.querySelector('#workspace-group-tabs').dataset.paneDrop === 'true'",
          "the sidebar did not accept the dragged pane")
    drag(up)
    current(first)
    driver.click(last)
    current(last)
    assert identity("drag-after") == other
    close_added_tab(driver, other, original, original_mode="block", allow_review=False)
    print(json.dumps({"drag_reorder": True, "dwell_cancel_merge_park": True, "same_pty_after_drag": True}), flush=True)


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

    heading, rest = task.split("\n", 1)
    palette(driver, "=" + heading)
    check(driver, """
        document.activeElement.id === 'shell-agent-input' && document.activeElement.value === arguments[0]
    """, "the palette did not open an editable, unsent agent request", heading)
    driver.type("#shell-agent-input", ENTER + rest)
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
    original = NATIVE["shell_identity"](pid)
    assert original[1] and original == NATIVE["shell_identity"](owned / "pid-0")
    assert not (owned / "agent-rejected").exists() and not (owned / "agent-proposed").exists()
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#command-block-list .command-block:last-child code')?.textContent === arguments[0]
    """, "the edited command did not finish in one terminal block", edited + suffix)

    open_agent()
    assert driver.execute("return document.querySelector('#shell-agent-result').hidden"), \
        "a command edited at the shell was incorrectly treated as a matching insertion"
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
    driver.type("#shell-agent-input", "Try a local output example")
    driver.click("#shell-agent-send")
    reply, _ = request(6, "Try a local output example")
    example = r"printf 'answer-%s\ntoken=private-%s\n' sample sample"
    review(reply, example)
    driver.click("#shell-agent-insert")
    closed()
    driver.type("#ime-input", ENTER)
    check(driver, """
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#command-block-list .command-block:last-child code')?.textContent === arguments[0]
    """, "the reviewed insertion did not complete", example)
    open_agent()
    check(driver, """
        !document.querySelector('#shell-agent-result').hidden &&
        document.querySelector('#shell-agent-outcome').textContent.includes('Exit 0') &&
        !document.querySelector('#shell-agent-output').textContent && !document.querySelector('#shell-agent-include').checked
    """, "the exact insertion was not linked to its shell outcome")
    driver.click("#shell-agent-preview")
    check(driver, """
        document.querySelector('#shell-agent-output').textContent.includes('answer-sample') &&
        document.querySelector('#shell-agent-output').textContent.includes('[redacted]') &&
        !document.querySelector('#shell-agent-output').textContent.includes('private-sample') &&
        !document.querySelector('#shell-agent-include').checked
    """, "preview did not filter the output or opted in automatically")
    driver.click("#shell-agent-include")
    driver.click("#shell-agent-close")
    closed()
    assert len(turns) == 6, "preview or dismissal sent an unsolicited message"
    open_agent()
    check(driver, """
        document.querySelector('#shell-agent-excerpt').hidden && !document.querySelector('#shell-agent-include').checked
    """, "a closed preview carried over its sharing permission")
    driver.click("#shell-agent-preview")
    check(driver, "!document.querySelector('#shell-agent-include').disabled", "preview was stale after reopening")
    driver.click("#shell-agent-include")
    driver.type("#shell-agent-input", "Interpret the selected output")
    driver.click("#shell-agent-send")
    reply, transcript = request(7, "Interpret the selected output")
    assert "answer-sample" in transcript and "private-sample" not in transcript
    reply.put({"action": "say", "message": "First pane response"})
    check(driver, "document.querySelector('#shell-agent-turns').textContent.includes('First pane response')",
          "the reviewed turn did not finish")
    driver.click("#shell-agent-close")
    driver.click("#terminal-new-jsh")
    check(driver, """
        document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt'
    """, "second local task shell was not ready")
    open_agent()
    assert not driver.execute("return document.querySelector('#shell-agent-turns').childElementCount"), \
        "a new PTY inherited the original conversation"
    driver.click("#shell-agent-close")
    closed()
    # Identify the idle second shell only after checking its empty agent.
    other_pid = owned / "agent-other-pid"
    driver.type("#ime-input", "echo $$ > agent-other-pid" + ENTER)
    wait_for(lambda: other_pid.exists() and other_pid.stat().st_size, "the second task shell did not report its PID")
    other = NATIVE["shell_identity"](other_pid)
    assert other[1] and other != original
    check(driver, """
        !document.querySelector('#terminal-close-tab').disabled && !document.querySelector('#input').disabled &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#command-block-list .command-block:only-child code')?.textContent === 'echo $$ > agent-other-pid'
    """, "the second task shell did not return to its prompt")
    close_added_tab(driver, other, original, original_mode="block", allow_review=False)
    open_agent()
    check(driver, "document.querySelector('#shell-agent-turns').textContent.includes('First pane response')",
          "the previous conversation was lost on a tab switch")
    driver.type("#shell-agent-input", "Follow up without evidence")
    driver.click("#shell-agent-send")
    reply, transcript = request(8, "Follow up without evidence")
    assert "First pane response" in transcript and "answer-sample" not in transcript and "private-sample" not in transcript
    reply.put({"action": "say", "message": "No repeated output"})
    check(driver, "document.querySelector('#shell-agent-turns').textContent.includes('No repeated output')",
          "the resumed task did not finish")
    reset()
    driver.click("#shell-agent-close")
    closed()
    assert len(turns) == 8
    if shutil.which("xdotool"):
        open_agent()
        driver.type("#shell-agent-input", "One more local example")
        driver.click("#shell-agent-send")
        reply, _ = request(9, "One more local example")
        review(reply, "echo original-example")
        confirmed = "echo reviewed-example"
        driver.clear("#shell-agent-draft")
        driver.type("#shell-agent-draft", confirmed)
        check(driver, "!document.querySelector('#shell-agent-confirm').disabled",
              "the reviewed draft was not eligible for native confirmation")

        def native_review(*keys):
            driver.click("#shell-agent-confirm")
            answer_command_review(driver, *keys)

        native_review("Return")
        check(driver, """document.querySelector('#shell-agent').open &&
              document.activeElement.id === 'shell-agent-draft' && document.activeElement.value === arguments[0] &&
              document.querySelector('#shell-agent-status').textContent.includes('Cancelled')""",
              "the native default action did not preserve the draft", confirmed)
        native_review("Tab", "space")
        closed()
        check(driver, """
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
            [...document.querySelectorAll('#command-block-list code')].filter(n => n.textContent === arguments[0]).length === 1 &&
            ![...document.querySelectorAll('#command-block-list code')].some(n => n.textContent === 'echo original-example')
        """, "one confirmation must submit exactly the reviewed line", confirmed)
        open_agent()
        check(driver, """document.querySelector('#shell-agent-outcome').textContent.includes('Confirmed run') &&
              document.querySelector('#shell-agent-outcome').textContent.includes('Exit 0') &&
              !document.querySelector('#shell-agent-include').checked""",
              "the confirmed line did not resolve locally to its exact result")
        assert len(turns) == 9, "confirmation sent a provider request"
        reset()
        driver.click("#shell-agent-close")
        closed()
        print(json.dumps({"shell_agent_confirm_cancel_default_and_run_once": True}), flush=True)
    print(json.dumps({"shell_agent_review_before_execution": True, "shell_agent_feedback_and_edit": True,
                      "shell_agent_private_edits_and_reset": True,
                      "shell_agent_per_pty": True, "shell_agent_reviewed_one_turn_output": True,
                      "shell_agent_stop_retry_and_close": True, "shell_agent_requests": len(turns)}), flush=True)


def exercise_bundled_workflows(driver):
    grid = driver.execute("return document.querySelector('#terminal-size').textContent")
    driver.type("#ime-input", "\ue009\ue008m\ue000")
    check(driver, """
        document.activeElement.id === 'workflow-search' &&
        document.querySelectorAll('#workflow-results button').length === 6 &&
        document.querySelector('#workflow-results').textContent.includes('Create feature branch')
    """, "the shared workflow examples were missing in a fresh profile")
    driver.type("#workflow-search", "\ue009\ue010\ue000")  # Ctrl+End
    check(driver, "!!document.querySelector('#workflow-results li:last-child button:focus')",
          "Ctrl+End did not select the last workflow")
    driver.keys("\ue008", "\ue004")  # Shift+Tab
    check(driver, "document.activeElement.id === 'workflow-close'",
          "Shift+Tab visited an unselected workflow")
    driver.keys("\ue004")
    check(driver, "!!document.querySelector('#workflow-results li:last-child button:focus')",
          "Tab lost the selected workflow")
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
    driver.type("#workflow-args input", "x\ue00c")
    check(driver, """
        document.querySelector('#workflow-fields').hidden &&
        !!document.querySelector('#workflow-results button:focus') &&
        document.querySelector('#workflow-search').value === 'find large files'
    """, "Escape closed Workflows or lost the original result")
    driver.keys(ENTER)
    check(driver, """
        document.activeElement === document.querySelector('#workflow-args input') &&
        document.activeElement.value.includes('x')
    """, "returning to a workflow lost the argument draft")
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
    driver.type("#shortcut-filter", "ui:command_palette")
    driver.click("#shortcut-settings-list li button")
    driver.click("#shortcut-record")
    driver.type("#shortcut-record", "\ue037")  # F7 is already owned by connect_remote_1.
    check(driver, """
        document.querySelector('#shortcut-preview').textContent === '"f7" = "ui:command_palette"' &&
        document.querySelector('#shortcut-conflict').textContent.includes('Connect to remote host 1') &&
        document.querySelector('#shortcut-unbind').disabled &&
        !document.querySelector('#command-palette').open
    """, "recording F7 did not preview its existing owner and the proposed shortcut")
    driver.keys("\ue00c")
    check(driver, """
        document.querySelector('#shortcut-settings').open &&
        document.querySelector('#shortcut-editor').hidden &&
        !!document.querySelector('#shortcut-settings-list button:focus') &&
        document.querySelector('#shortcut-filter').value === 'ui:command_palette'
    """, "Escape did not restore the filtered action after recording")
    driver.keys("\ue004")
    check(driver, "document.activeElement === document.querySelector('#shortcut-settings form button')",
          "Tab left shortcut settings from the selected action")
    driver.click("#shortcut-settings form button")
    driver.type("#ime-input", "\ue038")  # F8
    check(driver, "document.querySelector('#command-palette').open", "the palette alias did not run")
    # The query, search scopes and commands should be three consecutive
    # keyboard stops, including when unavailable actions precede the default.
    driver.keys("\ue004")  # Tab
    check(driver, """document.activeElement === document.querySelector('#palette-scopes button')""",
          "Tab skipped the default command scope")
    driver.keys("\ue004")
    check(driver, """document.activeElement.matches('#command-palette-results [data-default-action]')""",
          "Tab did not focus the command highlighted in the query")
    driver.keys("\ue00c")  # Escape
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


def toggle_wallpaper(driver, enabled):
    """Use the visible preference, keeping all three switches in sync."""
    selector = "#workspace-preferences .keep-wallpaper"
    check(driver, """document.querySelector(arguments[0]).checked !== arguments[1] &&
          document.querySelector('#workspace-wallpaper').hidden === arguments[1]""",
          "unexpected initial wallpaper setting", selector, enabled)
    driver.click(selector)
    check(driver, """
        document.querySelector('#workspace-wallpaper').hidden === !arguments[0] &&
        [...document.querySelectorAll('.keep-wallpaper')].every(box => box.checked === arguments[0]) &&
        localStorage.getItem('aether.workspace-wallpaper') === (arguments[0] ? '1' : '0')
    """, "wallpaper controls did not agree with the saved setting", enabled)


def exercise_settings_return(driver):
    driver.click("#settings-open")
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "settings not ready")
    font = "#terminal-font-family"
    original = driver.execute("return document.querySelector(arguments[0]).value", [font])
    driver.clear(font)
    driver.type(font, "Draft family")
    for link, child, close in [
        ("settings-clipboard", "terminal-clipboard-settings", "#terminal-clipboard-close"),
        ("settings-notifications", "notification-settings", None),
        ("settings-shortcuts", "shortcut-settings", None),
        ("settings-hosts", "remote-hosts", None),
    ]:
        driver.click("#" + link)
        check(driver, "document.getElementById(arguments[0]).open", f"{child} did not open", child)
        if child == "remote-hosts":
            check(driver, "document.getElementById('remote-hosts').getAttribute('aria-busy') === 'false'", "hosts still loading")
        if child in ("remote-hosts", "shortcut-settings"):
            query = "#remote-host-search" if child == "remote-hosts" else "#shortcut-filter"
            driver.type(query, "nonesuch")
            driver.keys("\ue00c")
            check(driver, """document.getElementById(arguments[0]).open &&
                document.activeElement === document.querySelector(arguments[1]) && !document.activeElement.value""",
                f"Escape did not clear the search in {child}", child, query)
        if close:
            driver.click(close)
        else:
            driver.keys("\ue00c")
        check(driver, """
            !document.getElementById(arguments[0]).open && document.getElementById('appearance').open &&
            document.activeElement.id === arguments[1] && document.getElementById('terminal-font-family').value === 'Draft family'
        """, f"returning from {child} lost the settings draft or focus", child, link)
    driver.click("#appearance-close")
    driver.click("#settings-open")
    check(driver, """!document.querySelector('#terminal-preferences-apply').disabled &&
        document.querySelector('#terminal-font-family').value === arguments[0]""",
        "explicit Close did not abandon the unsubmitted font", original)
    driver.click("#appearance-close")
    print(json.dumps({"settings_return_focus_and_draft": True, "close_discards_unsaved_settings": True}), flush=True)


def exercise_theme_preview(driver, owned):
    def background():
        return driver.execute("""
            const canvas = document.querySelector('#active-pane .terminal-surface > canvas[tabindex]');
            return Array.from(canvas.getContext('2d').getImageData(canvas.width-4,2,1,1).data);
        """)

    driver.click("#settings-open")
    check(driver, """!document.querySelector('#appearance-theme').disabled &&
        document.querySelector('#appearance-swatches').children.length === 16 &&
        !document.querySelector('#appearance-preview').hidden""", "native theme previews are missing")
    wait_for(lambda: background() == [0, 0, 0, 0], "the default wallpaper did not show through the live grid")
    toggle_wallpaper(driver, False)
    wait_for(lambda: background() == [17, 24, 32, 255], "the live grid did not recover its opaque background")
    original = background()
    driver.click('#appearance-theme option[value="light"]')
    check(driver, """document.querySelector('#appearance-contrast').textContent.startsWith('Preview') &&
        getComputedStyle(document.documentElement).colorScheme === 'dark' &&
        getComputedStyle(document.querySelector('#appearance-sample')).backgroundColor === 'rgb(250, 250, 250)'""",
        "light preview leaked to the workbench")
    assert background() == original
    driver.click("#appearance-apply")
    check(driver, """getComputedStyle(document.documentElement).colorScheme === 'light' &&
        !document.querySelector('#appearance-theme').disabled""", "light interface was not applied")
    wait_for(lambda: background() == [250, 250, 250, 255], "the live shell did not adopt its new colors")
    driver.click("#appearance-close")
    driver.click("#settings-open")
    check(driver, """document.querySelector('#appearance-theme').value === 'light' &&
        !document.querySelector('#appearance-theme').disabled""", "saved theme was not reloaded")
    theme_name = "Paper 雪"
    config = owned / "XDG_CONFIG_HOME/aether"
    target = config / "themes" / (theme_name + ".toml")
    before = (config / "appearance.json").read_bytes()

    def customize():
        driver.click("#appearance-customize")
        check(driver, """document.querySelector('#theme-editor').open &&
            document.querySelectorAll('#theme-editor input[type=color]').length === 19 &&
            document.activeElement.id === 'theme-editor-name'""", "theme editor did not open")
        driver.type("#theme-editor-name", theme_name)

    customize()
    driver.clear("#theme-color-1")
    driver.type("#theme-color-1", "#12zz45")
    assert driver.execute("""return document.querySelector('#theme-editor-save').disabled &&
        document.querySelector('#theme-color-1').getAttribute('aria-invalid') === 'true'""")
    driver.click("#theme-editor-reset")
    assert driver.execute("return document.querySelector('#theme-color-1').value") == "#FAFAFA"
    driver.click("#theme-editor-undo")
    check(driver, """document.querySelector('#theme-color-1').value === '#12zz45' &&
        document.querySelector('#theme-editor-save').disabled""", "Undo lost the invalid color draft")
    driver.click("#theme-editor-redo")
    check(driver, """document.querySelector('#theme-color-1').value === '#FAFAFA' &&
        document.querySelector('#theme-editor-name').value === arguments[0] &&
        !document.querySelector('#theme-editor-save').disabled""", "Redo did not recover the reset palette", theme_name)
    driver.click("#theme-editor-cancel")
    assert not target.exists() and (config / "appearance.json").read_bytes() == before
    customize()
    for selector, color in (("#theme-color-1", "f4e3d2"), ("#theme-color-18", "#123abc")):
        driver.clear(selector)
        driver.type(selector, color)
    check(driver, """getComputedStyle(document.querySelector('#theme-editor-sample')).backgroundColor === 'rgb(244, 227, 210)' &&
        getComputedStyle(document.querySelector('#theme-editor-swatches span:last-child')).backgroundColor === 'rgb(18, 58, 188)'""",
        "edited palette is not reflected in the preview")
    driver.click("#theme-editor-save")
    check(driver, """!document.querySelector('#theme-editor').open &&
        document.querySelector('#appearance-theme').value === arguments[0] &&
        document.querySelector('#appearance-contrast').textContent.startsWith('Preview')""",
        "saved copy did not remain a preview", theme_name)
    saved = target.read_bytes()
    assert saved and target.stat().st_mode & 0o777 == 0o600
    assert (config / "appearance.json").read_bytes() == before and background() == [250, 250, 250, 255]
    customize()
    driver.click("#theme-editor-save")
    check(driver, """document.querySelector('#theme-editor-status').textContent.includes('already exists') &&
        !document.querySelector('#theme-editor-cancel').disabled""", "duplicate theme was not refused")
    assert target.read_bytes() == saved
    driver.click("#theme-editor-cancel")
    driver.click("#appearance-apply")
    wait_for(lambda: background() == [244, 227, 210, 255], "the saved theme was not applied to the live shell")
    driver.click("#appearance-refresh")
    check(driver, """document.querySelector('#appearance-theme').value === arguments[0] &&
        !document.querySelector('#appearance-theme').disabled &&
        document.querySelector('#appearance-contrast').textContent.startsWith('Applied')""",
        "saved custom theme could not be reloaded", theme_name)
    print(json.dumps({"theme_editor_cancel": True, "theme_undo_redo": True, "private_copy": True, "no_overwrite": True,
                      "nineteen_colors": True, "explicit_apply": True}), flush=True)
    driver.click('#appearance-theme option[value="aether-default"]')
    driver.click("#appearance-apply")
    check(driver, """getComputedStyle(document.documentElement).colorScheme === 'dark' &&
        !document.documentElement.style.getPropertyValue('--accent')""", "theme reset left overrides")
    wait_for(lambda: background() == original, "the live shell did not recover its original palette")
    toggle_wallpaper(driver, True)
    wait_for(lambda: background() == [0, 0, 0, 0], "the live grid did not restore transparency")
    driver.click("#appearance-close")
    print(json.dumps({"isolated_theme_preview": True, "live_shell_palette_apply_and_reset": True}), flush=True)


def fitted_block_grid(driver):
    # A restart or a presentation switch can paint a saved frame before
    # the resize reaches the PTY. Match the default 12x24 cell viewport,
    # requested dimensions and the renderer's frame before taking a reading.
    return check(driver, """
        (() => {
            const get = id => document.getElementById(id);
            const pane = get('active-pane');
            const view = pane.querySelector('.viewport');
            const style = getComputedStyle(view);
            const width = view.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const height = view.clientHeight + get('terminal-chat-transcript').offsetHeight;
            const size = Math.floor(width / 12) + ' × ' + Math.floor(height / 24);
            return pane.dataset.presentation === 'block' && pane.dataset.chatSurface === 'prompt' &&
                get('fit-size').checked && !get('input').disabled &&
                size === get('cols').value + ' × ' + get('rows').value &&
                get('terminal-size').textContent === size &&
                get('cursor-status').textContent.startsWith(size + ' cells') && size;
        })()
    """, "Block did not finish fitting the native grid")


def exercise_local_companion(driver, binary):
    """Verify mutually exclusive surfaces without renting any PTY rows."""
    hidden = "document.querySelector('#organism-full').hidden && document.querySelector('#organism-compact').hidden"
    large = """!document.querySelector('#organism-full').hidden &&
        document.querySelector('#organism-compact').hidden &&
        document.querySelector('#organism-full').textContent.split('\\n').length >= 3 &&
        document.querySelector('#organism-full').getBoundingClientRect().bottom <
        document.querySelector('#command-block-list').getBoundingClientRect().bottom"""
    prompt = "document.querySelector('#active-pane').dataset.chatSurface === 'prompt'"
    check(driver, prompt + " && " + hidden + """ &&
        !document.querySelector('#eva-open').hidden &&
        document.querySelector('#shared-eva-enabled').checked &&
        document.querySelector('#organism-enabled').checked""", "a fresh profile should use Shared Eva alone")
    driver.click('#settings-open')
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "preferences unavailable")
    driver.click('#organism-settings summary')
    driver.click('#shared-eva-enabled')
    driver.click('#terminal-preferences-apply')
    check(driver, "document.querySelector('#appearance-status').textContent.includes('Saved. Restart')",
          "switching to local did not request a restart")
    driver.click('#appearance-close')
    assert driver.execute("return " + hidden), "local body appeared during the shared session"
    driver.close_terminal()
    driver.close()
    driver.open(binary, automatic=True)
    check(driver, large + " && document.querySelector('#eva-open').hidden",
          "disabling Shared Eva did not activate the default local companion")
    size = fitted_block_grid(driver)
    driver.click('#settings-open')
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "preferences unavailable")
    driver.click('#organism-settings summary')
    check(driver, """document.querySelector('#organism-enabled').checked &&
        !document.querySelector('#organism-care').checked && !document.querySelector('#organism-options').disabled &&
        document.querySelector('#terminal-preferences-apply').getBoundingClientRect().top >=
          document.querySelector('#appearance').getBoundingClientRect().top &&
        document.querySelector('#terminal-preferences-apply').getBoundingClientRect().bottom <=
          document.querySelector('#appearance').getBoundingClientRect().bottom""",
          "opening companion preferences did not reveal the enabled options and Save settings")
    driver.click('#organism-motion option[value="static"]')
    driver.click('#terminal-preferences-apply')
    check(driver, "document.querySelector('#appearance-status').textContent.startsWith('Saved.')",
          "companion settings were not saved")
    driver.click('#appearance-close')
    check(driver, large, "the full pose did not appear in the empty transcript")
    center = check(driver, """(() => {
        const card = document.querySelector('#startup-welcome .welcome-card').getBoundingClientRect();
        const button = document.querySelector('#organism-full');
        const pose = button.getBoundingClientRect();
        if (button.hidden || !pose.width || !pose.height) return false;
        const x = Math.round(pose.left + pose.width/2), y = Math.round(pose.top + pose.height/2);
        return (pose.left >= card.right || pose.top >= card.bottom) &&
            document.elementFromPoint(x, y) === button && {x, y};
    })()""", "the welcome card and the companion overlap or the pose is not clickable")
    driver.command("POST", "/actions", {"actions": [{
        "type": "pointer", "id": "companion", "parameters": {"pointerType": "mouse"},
        "actions": [{"type": "pointerMove", "duration": 0, **center}],
    }]})
    check(driver, """(() => {
        const pose = document.querySelector('#organism-full');
        return pose.matches(':hover') && !pose.hasAttribute('title') && pose.hasAttribute('aria-description') &&
            getComputedStyle(pose).backgroundColor === 'rgba(0, 0, 0, 0)';
    })()""", "hovering over the companion added a background or native tooltip")
    # Sample after the companion's capture listener, before an idle wake can
    # conceal a transient hide. Shift leaves the shell prompt unchanged.
    driver.execute("""
        document.addEventListener('keydown', event => {
            window.companionStayedVisible = event.isTrusted && event.key === 'Shift' &&
                !document.querySelector('#organism-full').hidden;
        }, {capture:true, once:true});
    """)
    driver.keys("\ue008")
    assert driver.execute("""
        const visible = window.companionStayedVisible;
        delete window.companionStayedVisible;
        return visible;
    """), "a trusted keystroke hid the static companion"
    assert size == fitted_block_grid(driver), "changing companion motion resized the terminal"
    driver.click('#organism-full')
    check(driver, """
        document.querySelector('#organism-inspector').open &&
        document.activeElement.id === 'organism-hello' &&
        document.querySelector('#organism-profile').textContent.includes('Static motion') &&
        !!document.querySelector('#organism-description').textContent
    """, "companion has no motion profile or explanation")
    position = """const button = document.querySelector('#organism-story');
        return [button.offsetLeft, button.offsetTop];"""
    story_position = driver.execute(position)
    stories = []
    for _ in range(2):
        old = driver.execute("return document.querySelector('#organism-reply').textContent")
        driver.click('#organism-story')
        check(driver, "document.querySelector('#organism-reply').textContent !== arguments[0]",
              "offline story did not advance", old)
        assert driver.execute(position) == story_position, "story button moved with the reply"
        stories.append(driver.execute("return document.querySelector('#organism-reply').textContent"))
    assert stories[0] != stories[1]
    driver.execute("document.querySelector('#organism-close').focus()")
    driver.keys("\ue008", "\ue004")  # Shift+Tab
    check(driver, "document.activeElement.id === 'organism-care-toggle'",
          "backward navigation left the inspector")
    driver.keys(ENTER)
    check(driver, """document.activeElement.id === 'organism-care-toggle' &&
        document.activeElement.getAttribute('aria-busy') === 'false' &&
        document.activeElement.getAttribute('aria-pressed') === 'true' &&
        !document.activeElement.disabled &&
        !document.querySelector('#organism-snooze').hidden""", "reminder opt-in did not persist")
    assert driver.execute(position) == story_position, "saving reminder preference moved story actions"
    driver.click('#organism-snooze')
    check(driver, "document.querySelector('#organism-reply').textContent.includes('20 minutes')",
          "snoozing the reminder did not report the delay")
    driver.click('#organism-close')
    driver.click('#terminal-shell-mode')
    check(driver, """document.querySelector('#organism-full').hidden &&
        !document.querySelector('#organism-compact').hidden &&
        document.querySelector('#organism-compact').textContent.length === 5""", "no exclusive compact pose")
    assert driver.execute("""
        const glyph = document.querySelector('#organism-compact').firstChild;
        const cell = document.createRange();
        const widths = Array.from(glyph.data, (_, index) => {
            cell.setStart(glyph, index);
            cell.setEnd(glyph, index + 1);
            return cell.getBoundingClientRect().width;
        });
        return Math.min(...widths) > 0 && Math.max(...widths) - Math.min(...widths) <= 1;
    """), "the compact ASCII pose has unequal character widths"
    driver.click('#terminal-block-mode')
    check(driver, large, "the transcript did not regain the full pose")
    for private in (True, False):
        if not driver.execute("return document.querySelector('#pane-menu').open"):
            driver.click('#pane-menu > summary')
        driver.click('#workspace-group-private-title')
        check(driver, "document.querySelector('#workspace-group-private-title').getAttribute('aria-pressed') === arguments[0]",
              "tab privacy did not change", str(private).lower())
        if driver.execute("return document.querySelector('#pane-menu').open"):
            driver.click('#pane-menu > summary')
        check(driver, hidden if private else large, "companion did not follow tab privacy")
    assert not driver.execute("return document.querySelector('#command-block-list').childElementCount")
    assert size == fitted_block_grid(driver), "changing companion visibility resized the terminal"
    print(json.dumps({"volatile_local_companion": True, "exclusive_body_and_glyph": True,
                      "privacy_retreat": True, "offline_stories": True, "same_grid": True}), flush=True)


def exercise_ai_settings(driver, owned, port, turns):
    config = owned / "XDG_CONFIG_HOME/aether/ai.json"
    driver.click("#settings-open")
    check(driver, """!document.querySelector('#appearance-theme').disabled &&
        !document.querySelector('#settings-ai').disabled""", "AI settings not ready")
    driver.click("#settings-ai")
    answer_native_dialog(driver, "AI provider", "Down", "Escape")
    check(driver, "!document.querySelector('#settings-ai').disabled", "settings cancel did not return")
    assert not config.exists() and not turns
    driver.click("#settings-ai")
    answer_native_dialog(driver, "AI provider", "Down", "Tab", *"fixture", "Tab", "ctrl+a", *port,
                         "Tab", "ctrl+a", "6", "4", "Tab", "0", "period", "2", "5", "Tab", "Tab", "space")
    check(driver, "document.querySelector('#appearance-status').textContent.includes('Ollama (local)')",
          "the local destination was not confirmed")
    assert config.stat().st_mode & 0o777 == 0o600
    assert json.loads(config.read_text()) == dict(backend="ollama", model="fixture",
                                                 port=int(port), max_tokens=64, temperature=0.25)
    assert not turns
    driver.click("#appearance-close")
    print(json.dumps({"native_provider_settings": True, "cancel_is_inert": True,
                      "no_request_on_save": True, "private_metadata_only": True}), flush=True)


def exercise_saved_agent_restart(driver, binary, owned, turns):
    folder = owned / "XDG_STATE_HOME/aether/shell-agent"
    marker = owned / "old-proposal"
    command = "echo example > old-proposal"

    def open_agent():
        driver.type("#ime-input", "\ue009\ue00ag\ue000")
        check(driver, "document.activeElement.id === 'shell-agent-input'", "missing fresh Shell Agent composer")
        if shutil.which("xdotool"):
            assert driver.execute("return document.querySelector('#shell-agent-provider').textContent") == "Ollama (local)"

    def saved_list(count):
        driver.click("#shell-agent-saved-toggle")
        check(driver, """!document.querySelector('#shell-agent-saved').hidden &&
            !document.querySelector('#shell-agent-saved-refresh').disabled &&
            document.querySelector('#shell-agent-saved-items').children.length === arguments[0]""",
            "unexpected number of saved tasks", count)

    open_agent()
    driver.type("#shell-agent-input", "Save this discussion 你好")
    driver.click("#shell-agent-send")
    wait_for(lambda: len(turns) == 1, "missing explicit model request")
    if shutil.which("xdotool"):
        assert turns[0][0]["model"] == "fixture"
        assert turns[0][0]["options"]["temperature"] == 0.25
        assert turns[0][0]["options"]["num_predict"] == 64
    turns[0][1].put({"action": "run", "command": command})
    check(driver, "document.querySelector('#shell-agent-draft').value === arguments[0]", "no proposal", command)
    assert not list(folder.glob("*.json")), "conversation was automatically persisted"
    driver.type("#shell-agent-draft", " private-edit")
    saved_list(0)
    assert driver.execute("return document.querySelector('#shell-agent-shelve').disabled")
    driver.clear("#shell-agent-draft")
    driver.type("#shell-agent-draft", command)
    check(driver, "!document.querySelector('#shell-agent-shelve').disabled", "save blocked after edit was undone")
    driver.click("#shell-agent-shelve")
    check(driver, """document.querySelector('#shell-agent-status').textContent.includes('Saved locally') &&
        !document.querySelector('#shell-agent-turns').childElementCount""", "explicit save did not clear the task")
    checkpoint, = folder.glob("*.json")
    assert checkpoint.stat().st_mode & 0o777 == 0o600
    raw = checkpoint.read_text()
    assert command in raw and "private-edit" not in raw and str(owned) not in raw
    driver.click("#shell-agent-close")
    driver.close_terminal()
    driver.close()
    config = owned / "XDG_CONFIG_HOME/aether"
    settings = json.loads((config / "appearance.json").read_text())["preferences"]
    assert set(settings) == {"font_family", "font_size", "local_shell", "scrollback_rows"}
    extra = config / "workbench.json"
    assert extra.stat().st_mode & 0o777 == 0o600
    flags = json.loads(extra.read_text())["organism"]
    assert flags["enabled"] and flags["care"] and flags["motion"] == "static"
    driver.open(binary, automatic=True)
    check(driver, """!document.querySelector('#organism-full').hidden &&
        document.querySelector('#organism-care').checked &&
        document.querySelector('#organism-motion').value === 'static'""",
        "companion settings did not survive a fresh process")
    driver.click('#organism-full')
    check(driver, "document.querySelector('#organism-reply').textContent.includes('Ask for a story')",
          "volatile companion replies leaked into a different process")
    driver.click('#organism-close')
    open_agent()
    assert driver.execute("return document.querySelector('#shell-agent-turns').hidden")
    saved_list(1)
    check(driver, "document.querySelector('#shell-agent-saved-items bdi').textContent.includes('你好')",
          "saved task lost its Unicode label")
    driver.click("#shell-agent-saved-items li button:first-of-type")
    check(driver, """document.querySelector('#shell-agent-draft').value === arguments[0] &&
        document.querySelector('#shell-agent-insert').disabled && document.querySelector('#shell-agent-confirm').disabled &&
        !document.querySelector('#shell-agent-copy').disabled && !document.querySelector('#shell-agent-reject').disabled""",
        "previous proposal acquired new delivery rights", command)
    assert not checkpoint.exists() and not marker.exists() and len(turns) == 1
    saved_list(0)
    driver.click("#shell-agent-shelve")
    check(driver, "document.querySelector('#shell-agent-saved').hidden", "resumed task was not saved again")
    saved_list(1)
    driver.click("#shell-agent-saved-items li button:nth-of-type(2)")
    check(driver, "document.activeElement.textContent === 'Cancel'", "delete confirmation should default to Cancel")
    driver.click("#shell-agent-saved-items li .saved-delete")
    check(driver, "document.querySelector('#shell-agent-saved-items').childElementCount === 0",
          "confirmed deletion did not refresh the list")
    assert not list(folder.glob("*.json")) and not marker.exists() and len(turns) == 1
    driver.click("#shell-agent-close")
    driver.close_terminal()
    print(json.dumps({"agent_resume_after_process_restart": True, "stale_proposal_copy_only": True,
                      "no_provider_or_pty_replay": True, "explicit_local_removal": True}), flush=True)


def exercise_interactive_vim(driver, owned):
    """Prove that the original shell remains blocked until its own editor exits."""
    def prompt():
        return driver.execute("""return document.activeElement.id === 'ime-input' &&
            !document.querySelector('#terminal-tools').dataset.center &&
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt'""")

    def send(text):
        wait_for(prompt, "no local shell prompt for Vim")
        driver.type("#ime-input", text + ENTER)

    def edited():
        return driver.execute("""return document.activeElement.id === 'vim9-input' &&
            document.querySelector('#vim9-screen').dataset.source === 'vim9' &&
            document.querySelector('#vim9-status').textContent.includes('native 中文.txt')""")

    def receipt(name, expected=None):
        file = owned / name
        wait_for(lambda: file.exists() and file.stat().st_size and prompt(), "missing " + name)
        if expected is not None:
            assert file.read_text().strip() == expected
        return file

    driver.click("#settings-open")
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "settings not ready")
    assert not driver.execute("return document.querySelector('#terminal-vim-workbench').checked")
    driver.click("#terminal-vim-workbench")
    driver.click("#terminal-preferences-apply")
    check(driver, "document.querySelector('#appearance-status').textContent.startsWith('Saved.')",
          "Vim shell preference did not persist")
    driver.click("#appearance-close")
    driver.click("#open")
    send("echo $$ > vim-shell-start")
    pid = NATIVE["shell_identity"](receipt("vim-shell-start"))
    send("vim --version > vim-version")
    assert "VIM" in receipt("vim-version").read_text()
    command = "vim -Nu NONE -n -i NONE -X -- 'native 中文.txt'"
    file = owned / "native 中文.txt"
    file.write_text("note\n")
    send(command + "; echo $? > vim-saved")
    wait_for(edited, "the native editor did not own the original filename and focus")
    driver.type("#vim9-input", "iChange \ue00c:q" + ENTER)
    check(driver, """document.querySelector('#vim9-status').textContent.includes('Modified') &&
        !document.querySelector('#vim9-input').disabled""", "unsaved quit lost the active editor")
    assert not (owned / "vim-saved").exists()
    driver.type("#vim9-input", ":wq" + ENTER)
    receipt("vim-saved", "0")
    assert file.read_text() == "Change note\n"
    # No prompt between editors. The next invocation can arrive before the
    # previous WebView receives the PTY's drained notification.
    following = "vim -Nu NONE -n -i NONE -X -- follow.txt"
    send(command + "; echo $? > vim-cancelled; " + following + "; echo $? > vim-follow")
    wait_for(edited, "second Vim shell entry was not accepted")
    driver.type("#vim9-input", ":cq 7" + ENTER)
    check(driver, """document.activeElement.id === 'vim9-input' &&
        document.querySelector('#vim9-screen').dataset.source === 'vim9' &&
        document.querySelector('#vim9-status').textContent.includes('follow.txt')""",
        "consecutive Vim shell invocations lost focus or returned busy")
    assert (owned / "vim-cancelled").read_text().strip() == "7"
    assert not (owned / "vim-follow").exists()
    driver.type("#vim9-input", "inext\ue00c:wq" + ENTER)
    receipt("vim-follow", "0")
    assert (owned / "follow.txt").read_text() == "next\n"
    send("echo $$ > vim-shell-end")
    assert NATIVE["shell_identity"](receipt("vim-shell-end")) == pid
    driver.close_terminal()
    print(json.dumps({"shell_vim_exact_argv": True, "shell_vim_refused_quit": True,
                      "shell_vim_exit_codes": [0, 7, 0], "shell_vim_same_pty": True,
                      "shell_vim_consecutive": True}), flush=True)


def exercise_shared_eva_startup(driver, binary, owned):
    """A saved choice only changes the native slot in a new window."""
    prefs = owned / "XDG_CONFIG_HOME/aether/workbench.json"

    def choose(enabled):
        driver.click("#settings-open")
        check(driver, """!document.querySelector('#terminal-preferences-apply').disabled &&
            !document.querySelector('#shared-eva-enabled').disabled""", "Eva settings not ready")
        if not driver.execute("return document.querySelector('#organism-settings').open"):
            driver.click("#organism-settings summary")
        assert driver.execute("return document.querySelector('#shared-eva-enabled').checked") != enabled
        driver.click("#shared-eva-enabled")
        driver.click("#terminal-preferences-apply")
        check(driver, "document.querySelector('#appearance-status').textContent.includes('Saved. Restart')",
              "settings did not explain that the active companion stays until restart")
        stored = json.loads(prefs.read_text())
        assert stored["shared_eva"] == enabled
        assert stored["organism"]["enabled"] and stored["organism"]["care"] and stored["vim_workbench"]
        driver.click("#appearance-close")

    choose(True)
    assert driver.execute("return document.querySelector('#eva-open').hidden")
    driver.close()
    driver.open(binary, automatic=True)
    check(driver, """!document.querySelector('#eva-open').hidden &&
        document.querySelector('#organism-enabled').checked &&
        document.querySelector('#organism-full').hidden && document.querySelector('#organism-compact').hidden""",
        "Shared Eva did not replace the offline surface")
    choose(False)
    assert not driver.execute("return document.querySelector('#eva-open').hidden")
    driver.close_terminal()
    driver.close()
    driver.open(binary, automatic=True)
    check(driver, """document.querySelector('#eva-open').hidden &&
        !document.querySelector('#organism-options').disabled && !document.querySelector('#organism-full').hidden""",
        "the offline companion did not return after disabling Shared Eva")
    driver.close_terminal()
    print(json.dumps({"shared_eva_startup": "off/on/off", "offline_preferences_preserved": True}), flush=True)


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
    # A pointer drag preserves keyboard focus on the separator. Crossing
    # the drawer threshold must keep that control available until dismissed.
    resize(600, 540)
    check(driver, """
        document.querySelector('#terminal-stage').classList.contains('sidebar-drawer') &&
        document.activeElement.id === 'sidebar-resize'
    """, "the sidebar separator lost focus on entering drawer mode")
    assert width(sidebar) == preferred, "the focused drawer lost the selected width"
    driver.click("#terminal-tab")
    wait_for(lambda: width(sidebar) == 0, "return to the terminal did not dismiss the focused drawer")
    resize(1080, 720)
    wait_for(lambda: width(sidebar) == preferred, "the desktop sidebar lost its width after dismissal")
    check(driver, "document.activeElement.id === 'ime-input'", "the terminal did not regain keyboard focus")
    resize(600, 540)
    wait_for(lambda: width(sidebar) == 0, "narrow sidebar did not collapse")
    pane = width("#active-pane")
    driver.click("#terminal-sidebar-toggle")
    wait_for(lambda: width(sidebar) == preferred, "the drawer lost the selected width")
    assert width("#active-pane") == pane, "temporary sidebar resized the underlying shell"
    driver.click("#terminal-tab")
    wait_for(lambda: width(sidebar) == 0, "return to the terminal did not dismiss the drawer")
    # A keyboard-opened drawer can cover the prompt completely. Escape
    # belongs to the drawer until it hands the keyboard back to the shell.
    driver.type("#ime-input", "\ue009\\\ue000")
    check(driver, """!document.querySelector('#terminal-sidebar').hidden &&
        document.querySelector('#terminal-sidebar').contains(document.activeElement)""",
          "the temporary sidebar left the keyboard on the underlying terminal")
    driver.keys("\ue00c")
    check(driver, """document.querySelector('#terminal-sidebar').hidden &&
        document.activeElement.id === 'ime-input'""", "Escape did not return from the sidebar to the prompt")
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
    check(driver, """
        !document.querySelector('.terminal-tabs-bar, #tabs-enabled') &&
        document.querySelector('#workspace-group-tabs').closest('#terminal-sidebar') &&
        document.querySelector('.terminal-workbench').firstElementChild.matches('.terminal-toolbar')
    """, "only the terminal toolbar should remain above the active pane")
    driver.type("#ime-input", "\ue009\ue00ab\ue000")
    check(driver, "!document.querySelector('#sidebar-terminals').open", "shortcut did not collapse the terminal list")
    driver.type("#ime-input", "\ue009\ue00ab\ue000")
    check(driver, "document.querySelector('#sidebar-terminals').open", "shortcut did not restore the terminal list")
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
            driver.type("#chat-find-query", "\ue033")
            check(driver, "document.querySelector('#chat-find-count').textContent === '1 / 2'",
                  "F3 did not wrap to the first match")
            driver.type("#chat-find-query", "\ue009\ue010\ue000")
            check(driver, "document.querySelector('#chat-find-count').textContent === '2 / 2'",
                  "Ctrl+End did not reach the final match")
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


TIMED_OUT_CLOSE = "Close workspace tabs: Terminal process inspection timed out. Prepare again."
STALE_CLOSE = "Close workspace tabs: Terminal activity changed during close inspection. Prepare again."
WORK_CHANGED_CLOSE = "Close workspace tabs: Selected terminal work changed. No terminals closed; prepare again."
PANE_CHANGED_CLOSE = "Closed 0 of 1 pane. 1 still open. Terminal work changed during close. Review this pane again."


def tab_close_state(driver):
    return driver.execute("""
        const get = id => document.getElementById(id);
        const pane = get('active-pane').dataset;
        return {
            tabs: Array.from(get('workspace-group-tab-list').children, tab =>
                [tab.dataset.groupId, tab.dataset.paneKey, tab.getAttribute('aria-current') === 'true']),
            ready: !get('terminal-close-tab').disabled && !get('input').disabled &&
                (pane.presentation === 'terminal' || pane.chatSurface === 'prompt'),
            review: get('terminal-close-review').open,
            status: get('status').textContent
        };
    """)


def shell_at_prompt(identity):
    pid, started = identity
    stat = Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()
    assert started and stat[19] == started, "the added shell changed before close"
    return stat[0] == 'S' and int(stat[2]) == int(stat[3]) == int(stat[5]) == pid


def close_added_tab(driver, identity, original, *, original_mode="terminal", allow_review=True):
    # Close the entire added tab. The pane-only Close action intentionally
    # leaves unrelated workspace tabs parked when the last split goes away.
    wait_for(lambda: shell_at_prompt(identity), "the added shell did not regain the foreground")
    before = tab_close_state(driver)
    tabs = before["tabs"]
    assert before["ready"] and not before["review"] and len(tabs) == 2
    source, = [tab[:2] for tab in tabs if not tab[2]]
    assert NATIVE["birth"](original[0]) == original[1]

    def result():
        state = tab_close_state(driver)
        if state["review"] or len(state["tabs"]) == 1:
            return state
        assert state["tabs"] == tabs, "tab selection changed during close"
        # The final local pane check can also refuse before closing anything.
        # Accept only the exact zero-of-one receipt, never a partial result
        # or an unconfirmed remote close.
        if (state["ready"] and state["status"] in (STALE_CLOSE, WORK_CHANGED_CLOSE, TIMED_OUT_CLOSE, PANE_CHANGED_CLOSE)
                and state["status"] != before["status"]):
            return state

    driver.click("#terminal-close-tab")
    try:
        state = wait_for(result, "tab close did not finish or request confirmation")
    except AssertionError as error:
        raise AssertionError(f"{error} {tab_close_state(driver)}") from error
    if state["review"]:
        assert allow_review, "an idle tab unexpectedly requested confirmation"
        assert state["tabs"] == tabs
        assert driver.execute("return document.activeElement.id === 'terminal-close-cancel'")
        driver.click("#terminal-close-confirm")
    elif len(state["tabs"]) == 2:
        # An idle jsh can wake during native inspection. Only a fresh explicit
        # refusal permits one new request for the same owned, foreground shell.
        # Never reuse an approval or confirm a second request automatically.
        wait_for(lambda: shell_at_prompt(identity), "the refused shell did not settle")
        assert NATIVE["birth"](original[0]) == original[1]
        assert tab_close_state(driver) == state, "the refused close target changed"
        driver.click("#terminal-close-tab")
        print(json.dumps({"tab_close_prepared_again": True}), flush=True)
    check(driver, """
        document.querySelector('#active-pane').dataset.presentation === arguments[0] &&
        (arguments[0] === 'terminal' || document.querySelector('#active-pane').dataset.chatSurface === 'prompt') &&
        document.querySelector('#workspace-group-tab-list').childElementCount === 1 &&
        document.activeElement.id === 'ime-input' && !document.querySelector('#close').disabled
    """, "the original plain shell did not resume" if original_mode == "terminal"
          else f"the original {original_mode} prompt did not resume", original_mode)
    assert tab_close_state(driver)["tabs"] == [[*source, True]]
    assert NATIVE["birth"](original[0]) == original[1]
    wait_for(lambda: NATIVE["birth"](identity[0]) != identity[1], "the added shell survived close")


def verify_tab_input(driver, receipt, mode, original):
    driver.type("#ime-input", f"echo $$ > {receipt}" + ENTER)
    wait_for(lambda: receipt.exists() and receipt.stat().st_size, f"{mode} tab ignored input")
    identity = NATIVE["shell_identity"](receipt)
    assert identity[1] and identity != original
    # The file can appear before jsh finishes the command. Close only after
    # the new card and prompt have settled, so the close review stays current.
    check(driver, """
        !document.querySelector('#terminal-close-tab').disabled &&
        (arguments[0] === 'terminal' ||
         (document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
          !!document.querySelector('#terminal-chat-transcript .command-block')))
    """, f"{mode} tab did not return to its prompt", mode)
    close_added_tab(driver, identity, original)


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
    verify_tab_input(driver, owned / "tab-initial", "chat", (pid, started))
    for mode in ("block", "unified", "chat", "terminal"):
        driver.click("#settings-open")
        driver.click(f'#new-tab-view option[value="{mode}"]')
        driver.click("#appearance-close")
        check(driver, """
            localStorage.getItem('aether.new-tab-view') === arguments[0] &&
            document.querySelector('#startup-view').value === 'chat' &&
            document.querySelector('#active-pane').dataset.presentation === 'terminal'
        """, "changing the tab default affected startup or the running shell", mode)
        driver.type("#ime-input", "\ue009\ue008t\ue000")
        check(driver, """
            document.querySelector('#active-pane').dataset.presentation === arguments[0] &&
            document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
            document.activeElement.id === 'ime-input' && !document.querySelector('#input').disabled
        """, "Ctrl+Shift+T did not open one focused tab", mode)
        verify_tab_input(driver, owned / ("tab-" + mode), mode, (pid, started))
    for label, mode in [("Shell", "terminal"), ("Block", "block"), ("Unified", "unified"),
                        ("Chat", "chat"), ("sidebar", "chat")]:
        if label == "sidebar":
            new_session(driver, "chat")
        else:
            palette(driver, f"New {label} tab")
        check(driver, """
            document.querySelector('#active-pane').dataset.presentation === arguments[0] &&
            document.querySelector('#workspace-group-tab-list').childElementCount === 2 &&
            document.activeElement.id === 'ime-input' && !document.querySelector('#input').disabled &&
            localStorage.getItem('aether.new-tab-view') === 'terminal' &&
            localStorage.getItem('aether.startup') === 'chat'
        """, f"{label} action did not open just one focused tab with preferences intact", mode)
        verify_tab_input(driver, owned / ("explicit-" + label), mode, (pid, started))
    resumed = owned / "resumed-pid"
    driver.type("#ime-input", f"echo $$ > {resumed}" + ENTER)
    wait_for(lambda: resumed.exists() and resumed.stat().st_size, "original shell ignored input")
    assert NATIVE["shell_identity"](resumed) == (pid, started)
    driver.close_terminal()
    wait_for(lambda: NATIVE["birth"](pid) != started, "the selected shell survived Close")
    print(json.dumps({"custom_shell_and_explicit_jsh": True, "new_tab_keyboard_with_modifiers": True,
                      "new_tab_palette_and_sidebar": True,
                      "new_tab_modes": ["shell", "block", "unified", "chat"]}), flush=True)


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
        document.querySelector('#new-tab-view').value === 'terminal' &&
        document.querySelector('#startup-view').value === 'chat'
    """, "new-tab and startup preferences did not survive reload independently")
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


def exercise_presentations(driver, owned):
    """Check the same retained commands against live grid metrics and palette."""
    driver.command("POST", "/window/rect", {"width": 1440, "height": 900})
    # Compare exact theme colors on the opaque surface. The default
    # wallpaper deliberately makes the transcript background transparent.
    driver.click("#settings-open")
    toggle_wallpaper(driver, False)
    driver.click("#appearance-close")
    sample = owned / "bin" / "build-sample"
    sample.write_text("#!/bin/sh\nprintf '\\033[31msrc/main.rs:42\\033[0m  编译完成  3 tests passed\\n'\n")
    sample.chmod(0o700)
    for number, command in enumerate(["echo plain-output", "build-sample"], 1):
        driver.type("#ime-input", command + ENTER)
        check(driver, """
            document.querySelectorAll('#command-block-list .command-block').length === arguments[0] &&
            document.querySelector('#active-pane').dataset.chatSurface === 'prompt'
        """, "the typography fixture did not reach its prompt", number)
    check(driver, "document.querySelector('#command-block-list textarea').scrollTop === 0",
          "a trailing newline hid the single line of output")

    def verify(size, family, background, foreground, red):
        height = (size * 4 + 2) // 3
        check(driver, """
            (() => {
                const list = document.querySelector('#command-block-list');
                const live = getComputedStyle(document.querySelector('#ime-input'));
                const fields = [...list.querySelectorAll('[data-copy-region="command"],[data-copy-region="output"]')];
                const output = list.querySelectorAll('[data-copy-region="output"]');
                const ink = output[1]?.querySelector('span');
                return live.fontSize === arguments[0] && live.lineHeight === arguments[1] &&
                    live.fontFamily.includes(arguments[2]) && fields.length === 4 &&
                    fields.every(node => {
                        const style = getComputedStyle(node);
                        return style.fontSize === live.fontSize && style.lineHeight === live.lineHeight &&
                            style.fontFamily === live.fontFamily;
                    }) && getComputedStyle(list).backgroundColor === arguments[3] &&
                    getComputedStyle(output[0]).color === arguments[4] &&
                    ink && getComputedStyle(ink).color === arguments[5];
            })()
        """, "the transcript font or palette diverged from the live terminal",
              f"{size}px", f"{height}px", family, background, foreground, red)

    def modes(size, family, colors):
        for mode, control in [("terminal", "shell-mode"), ("unified", "unified-mode"),
                              ("chat", "chat-toggle"), ("block", "block-mode")]:
            driver.click("#terminal-" + control)
            check(driver, "document.querySelector('#active-pane').dataset.presentation === arguments[0]",
                  "view did not change", mode)
            if mode != "terminal":
                verify(size, family, *colors)

    dark = ("rgb(17, 24, 32)", "rgb(217, 229, 239)", "rgb(205, 49, 49)")
    modes(18, "monospace", dark)
    # The dock can grow or shrink without resizing the application PTY.
    grid = fitted_block_grid(driver)

    def verify_input_height(content_height, expected_grid=None):
        check(driver, """
            (() => {
                const view = document.querySelector('#active-pane .viewport');
                const top = view.getBoundingClientRect().top + view.clientTop;
                const caret = document.querySelector('#ime-input').getBoundingClientRect();
                return view.clientHeight === arguments[0] &&
                    caret.top >= top && caret.bottom <= top + view.clientHeight &&
                    (!arguments[1] || document.querySelector('#terminal-size').textContent === arguments[1]);
            })()
        """, "Block prompt clipped the caret or resized the PTY", content_height, expected_grid)

    verify_input_height(96, grid)
    columns = int(grid.split("×")[0])
    driver.type("#ime-input", "echo " + "Q" * (2 * columns))
    verify_input_height(144, grid)
    driver.type("#ime-input", "\ue009a\ue000")
    verify_input_height(144, grid)
    driver.type("#ime-input", "\ue009e\ue000")
    driver.type("#ime-input", "\ue009u\ue000")
    verify_input_height(96, grid)
    # A draft taller than the seven-row cap must follow both cursor ends.
    # Require a real scroll before checking the caret to avoid reading the
    # previous layout while the PTY is still processing the shortcut.
    scroll = "document.querySelector('#active-pane .viewport').scrollTop"
    home = driver.execute("return " + scroll)
    # The heading and nine input rows need three more rows than fit. The
    # height can already be capped while the PTY is echoing the last keys.
    end = home + 3 * 24
    driver.type("#ime-input", "echo " + "X" * (8 * columns))
    check(driver, scroll + " === arguments[0]", "long Block draft did not finish scrolling", end)
    verify_input_height(168, grid)
    driver.type("#ime-input", "\ue009a\ue000")
    check(driver, scroll + " === arguments[0]", "Block did not follow Home", home)
    verify_input_height(168, grid)
    driver.type("#ime-input", "\ue009e\ue000")
    check(driver, scroll + " === arguments[0]", "Block did not follow End", end)
    verify_input_height(168, grid)
    driver.type("#ime-input", "\ue009u\ue000")
    verify_input_height(96, grid)
    # Exercise both a plain textarea and an ANSI span in the actual WebView.
    for selector, expected in [("textarea", "plain-output"), ("pre span", "src/main.rs:42")]:
        point = driver.execute("""
            const node = document.querySelector('#command-block-list ' + arguments[0]);
            const rect = node.getBoundingClientRect();
            return {x: Math.floor(rect.left + 79), y: Math.floor(rect.top + 10)};
        """, [selector])
        click = [{"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]
        driver.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "word", "parameters": {"pointerType": "mouse"},
            "actions": [{"type": "pointerMove", "duration": 0, **point}, *click,
                        {"type": "pause", "duration": 75}, *click],
        }]})
        check(driver, """
            (() => {
                const node = document.querySelector('#command-block-list ' + arguments[0]);
                const text = node.tagName === 'TEXTAREA'
                    ? node.value.slice(node.selectionStart, node.selectionEnd)
                    : document.getSelection().toString();
                return text === arguments[1];
            })()
        """, "double-click did not preserve the full token in " + selector, selector, expected)
    driver.type("#ime-input", "\ue009=\ue000")
    verify(19, "monospace", *dark)
    verify_input_height(104)
    driver.click("#settings-open")
    check(driver, "!document.querySelector('#terminal-preferences-apply').disabled", "settings unavailable")
    driver.type("#ui-font-size", "\ue013\ue013\ue004")
    check(driver, "getComputedStyle(document.documentElement).fontSize === '15px'", "UI resize failed")
    verify(19, "monospace", *dark)
    for selector, value in [("#terminal-font-family", "DejaVu Sans Mono"), ("#terminal-font-size", "22")]:
        driver.clear(selector)
        driver.type(selector, value)
    driver.click("#terminal-preferences-apply")
    check(driver, "document.querySelector('#appearance-status').textContent.startsWith('Saved.')",
          "font preferences did not persist")
    driver.click('#appearance-theme option[value="light"]')
    driver.click("#appearance-apply")
    check(driver, "getComputedStyle(document.documentElement).colorScheme === 'light'", "light theme missing")
    driver.click("#appearance-close")
    modes(22, "DejaVu Sans Mono", ("rgb(250, 250, 250)", "rgb(20, 20, 20)", "rgb(200, 0, 0)"))
    verify_input_height(120)
    driver.type("#ime-input", "seq 1 80" + ENTER)
    check(driver, """
        document.querySelectorAll('#command-block-list .command-block').length === 3 &&
        document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
        document.querySelector('#active-pane .viewport').scrollTop > 0
    """, "full grid did not return to the bottom prompt")
    verify_input_height(120)
    for last in (6000, 60000):
        driver.type("#ime-input", f"seq 1 {last}; echo 完成" + ENTER)
        check(driver, r"""
            (() => {
                const card = document.querySelector('#command-block-list .command-block:last-child');
                const output = card?.querySelector('textarea');
                const value = output?.value ?? '';
                return document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
                    value.endsWith(arguments[0] + '\n完成\n') &&
                    new TextEncoder().encode(value).length === arguments[1] &&
                    !!card.querySelector('.command-block-truncated') === arguments[2] &&
                    output.scrollTop > 0 && Math.abs(output.scrollHeight-output.clientHeight-output.scrollTop) < 3;
            })()
        """, "long command output did not display its final lines", last,
              min(256 * 1024, sum(len(str(i)) + 1 for i in range(1, last + 1)) + 7), last == 60000)
    driver.close_terminal()
    print(json.dumps({"terminal_fonts": [18, 19, 22], "themes": ["aether-default", "light"],
                      "block_input_heights": [96, 144, 96, 168, 96, 104, 120],
                      "retained_ansi_and_plain_output": True, "long_output_tail_visible": True}), flush=True)


def exercise_codex_history(driver, owned, codex):
    """Use an isolated CLI with no account and real X11 selection ownership."""
    if not shutil.which("xclip"):
        raise RuntimeError("the Codex history exercise requires xclip")
    tool = owned / "bin" / "read-codex-history"
    node = shutil.which("node")
    path = (str(Path(node).parent) + ":" if node else "") + "/usr/bin:/bin"
    # No request is submitted. The CLI's initial screen keeps the foreground
    # PTY while we select known output in the primary screen's scrollback.
    tool.write_text(
        '#!/bin/sh\nset -eu\ncd "$HOME"\nmkdir -p "$HOME/isolated-codex"\n'
        "i=0\nwhile [ \"$i\" -lt 280 ]; do\n"
        "  printf 'HISTORY alpha beta src/目录.rs:42 行尾\\n'\n  i=$((i+1))\ndone\n"
        'echo "$$" > "$HOME/codex-pid"\n'
        'exec env -i HOME="$HOME" CODEX_HOME="$HOME/isolated-codex" SHELL=/bin/bash '
        'USER=test LANG=C.UTF-8 TERM=xterm-256color COLORTERM=truecolor '
        'HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 '
        f'PATH={shlex.quote(path)} {shlex.quote(str(codex))} --no-alt-screen\n'
    )
    tool.chmod(0o700)
    driver.command("POST", "/window/rect", {"width": 1320, "height": 800})
    # Native window decorations vary. Wait for the actual fitted grid before
    # launching the CLI, including the transcript above the short prompt.
    fitted_block_grid(driver)
    driver.type("#ime-input", tool.name + ENTER)
    pid_file = owned / "codex-pid"
    wait_for(lambda: pid_file.exists() and pid_file.stat().st_size, "Codex did not start")
    pid = int(pid_file.read_text())
    started = NATIVE["birth"](pid)
    assert started
    canvas = "document.querySelector('canvas[aria-label=\"Codex terminal history\"]')"
    copied = []
    for mode, control in (("block", None), ("unified", "unified-mode"),
                          ("chat", "chat-toggle"), ("terminal", "shell-mode")):
        if control:
            driver.click("#terminal-" + control)
        # A presentation change can retire the reader while the PTY is being
        # resized. Wait for the canvas to match the new viewport before paging.
        check(driver, """
            (() => {
                const pane = document.querySelector('#active-pane');
                const view = pane.querySelector('.viewport');
                const style = getComputedStyle(view);
                const cols = Math.floor((view.clientWidth - parseFloat(style.paddingLeft)
                    - parseFloat(style.paddingRight)) / 12);
                const rows = Math.floor((view.clientHeight - parseFloat(style.paddingTop)
                    - parseFloat(style.paddingBottom)) / 24);
                return pane.dataset.presentation === arguments[0] &&
                    (arguments[0] === 'terminal' || pane.dataset.chatSurface === 'running') &&
                    cols >= 40 && rows >= 14 &&
                    document.querySelector('#terminal-size').textContent === cols + ' × ' + rows;
            })()
        """, "Codex grid did not settle in " + mode, mode)

        def open_reader():
            if driver.execute(f"return !{canvas}.hidden"):
                return True
            driver.type("#ime-input", "\ue00e")
            return False

        wait_for(open_reader, "Codex inline history did not open", timeout=8)
        if mode == "block":
            original = driver.execute(NATIVE["READ"])["current_tab"]
            driver.type("#new-local-tab", ENTER)
            wait_for(lambda: (s := driver.execute(NATIVE["READ"]))["writable"] and
                     s["current_tab"] not in (None, original), "second local tab did not open")
            assert driver.execute(f"return {canvas}.hidden"), "Codex reader leaked into the other tab"
            NATIVE["click_tab"](driver, original)
            check(driver, f"!{canvas}.hidden", "returning to Codex lost the inline reader")
        driver.type("#ime-input", "\ue00e")
        left, top, width, height = driver.execute(f"""
            const r = {canvas}.getBoundingClientRect();
            const [cols, rows] = document.querySelector('#terminal-size').textContent.split('×').map(Number);
            return [r.left, r.top, r.width / cols, r.height / rows];
        """)
        assert width > 0 and height > 0

        def point(row, col, duration=0):
            return {"type": "pointerMove", "duration": duration,
                    "x": round(left + (col + .45) * width), "y": round(top + (row + .5) * height)}

        def select(start, end, expected, *, rectangle=False):
            down, up = ({"type": kind, "button": 0} for kind in ("pointerDown", "pointerUp"))
            actions = [point(*start), down]
            if end is None:
                actions.extend([up, {"type": "pause", "duration": 75}, down])
            else:
                actions.append(point(*end, 200))
            actions.append(up)
            if rectangle:
                driver.command("POST", "/actions", {"actions": [{"type": "key", "id": "modifier",
                    "actions": [{"type": "keyDown", "value": "\ue00a"}]}]})
            driver.command("POST", "/actions", {"actions": [{"type": "pointer", "id": "reader",
                "parameters": {"pointerType": "mouse"}, "actions": actions}]})
            if rectangle:
                driver.command("POST", "/actions", {"actions": [{"type": "key", "id": "modifier",
                    "actions": [{"type": "keyUp", "value": "\ue00a"}]}]})
            check(driver, """
                !document.querySelector('#copy-selection').disabled &&
                !!document.querySelector('#inline-history-selection span') &&
                !document.querySelector('#terminal-selection span')
            """, "missing history selection in " + mode)
            driver.type("#ime-input", "\ue009\ue008c\ue000")
            def matches():
                result = subprocess.run(["xclip", "-selection", "clipboard", "-o"],
                                        capture_output=True, timeout=4)
                return result.returncode == 0 and result.stdout == expected.encode()
            wait_for(matches, f"incorrect history copy in {mode} for {expected!r}", timeout=4)
            assert driver.execute(f"return !{canvas}.hidden"), "copy returned to the live screen"
            assert NATIVE["birth"](pid) == started, "copy interrupted Codex"
            copied.append(expected)

        select((4, 8), (4, 12), "alpha")
        select((6, 12), (5, 19), "src/目录.rs:42 行尾\nHISTORY alpha")
        select((7, 24), None, "src/目录.rs:42")
        select((8, 14), (10, 17), "beta\nbeta\nbeta", rectangle=True)
        driver.type("#ime-input", "\ue00f")
        check(driver, """
            document.querySelector('#copy-selection').disabled &&
            !document.querySelector('#inline-history-selection span')
        """, "a page change left a stale history selection")
        for _ in range(4):
            if driver.execute(f"return {canvas}.hidden"):
                break
            driver.type("#ime-input", "\ue00f")
        check(driver, f"{canvas}.hidden", "did not return to the live Codex session")
    print(json.dumps({"codex_history_modes": 4, "verified_copies": len(copied), "tab_restored": True,
                      "same_foreground_process": True, "page_change_clears_selection": True}), flush=True)


def run(binary, jsh, *, restart_only=False, presentation_only=False, codex_history=None):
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
        if restart_only or presentation_only or codex_history:
            # These fixtures start with the Block companion, output textarea
            # or history canvas. The ordinary startup test exercises Unified.
            env["AETHER_STARTUP"] = "block"
        if restart_only:
            NATIVE["select_vim9"](launch, env)
        provider, agent_turns = cleanup.enter_context(workbench_provider(env))
        desktop_port = None
        if restart_only and shutil.which("xdotool"):
            desktop_port = env["AETHER_AI_BASE_URL"].rsplit(":", 1)[1]
            for name in list(env):
                if name.startswith("AETHER_AI_"):
                    del env[name]
            # The loopback fixture rejects Authorization. A desktop profile
            # must not silently pick up credentials from the environment.
            env["AETHER_AI_API_KEY"] = "unused-synthetic-fixture-value"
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
        if codex_history:
            exercise_codex_history(driver, owned, codex_history)
            return
        if presentation_only:
            exercise_presentations(driver, owned)
            return
        if restart_only:
            exercise_settings_return(driver)
            exercise_theme_preview(driver, owned)
            if desktop_port:
                exercise_ai_settings(driver, owned, desktop_port, agent_turns)
                assert not provider[0]
            exercise_local_companion(driver, binary)
            exercise_saved_agent_restart(driver, binary, owned, agent_turns)
            exercise_interactive_vim(driver, owned)
            exercise_shared_eva_startup(driver, binary, owned)
            return
        pid, started = exercise_shell(driver, owned)
        # Compare with the settled grid from the last stty probe, before
        # exercise_layout starts changing the window and sidebar size.
        exercise_bundled_workflows(driver)
        exercise_commands(driver)
        exercise_unified(driver, owned, (pid, started))
        exercise_shell_agent(driver, owned, agent_turns)
        exercise_pane_drag(driver, owned)
        exercise_early_input(driver, owned)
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
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--codex-history", type=Path, help="test inline history with this Codex CLI in a private home")
    selection.add_argument("--presentation-only", action="store_true", help="terminal fonts and themes across four views")
    selection.add_argument("--restart-only", action="store_true", help="theme preview and explicitly saved agent tasks across app restarts")
    args = parser.parse_args()
    run(args.binary.resolve(strict=True), args.jsh.resolve(strict=True), restart_only=args.restart_only,
        presentation_only=args.presentation_only,
        codex_history=args.codex_history.resolve(strict=True) if args.codex_history else None)
