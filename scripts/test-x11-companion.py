#!/usr/bin/env python3
"""Run the native Eva journey against JWM in an authenticated private Xvfb."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import select
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid


WORK_CARD_MARKER = "AETHER_EVA_REVIEW"
FAILED_COMMAND_MARKER = "AETHER_EVA_FAILED_COMMAND"


def click_card_control(driver, selector):
    driver.execute("document.querySelector(arguments[0]).scrollIntoView({block: 'center', inline: 'nearest'});", [selector])
    driver.click(selector)


def prepare_work_card_fixture(binaries):
    shell_fixture = binaries / "evatest"
    shell_fixture.write_text(
        "#!/bin/sh\nstty -echo\ntrap 'stty echo' 0\n"
        f"printf '\\033[2J\\033[H%s' {WORK_CARD_MARKER}\n"
        "IFS= read -r eva_gate\n"
    )
    shell_fixture.chmod(0o700)
    failure_fixture = binaries / "evafail"
    failure_fixture.write_text(f"#!/bin/sh\nprintf '%s\\n' {FAILED_COMMAND_MARKER}\nexit 7\n")
    failure_fixture.chmod(0o700)


def exercise_work_card(driver, fixtures, resize_window, keyboard=None, *, proactivity=False,
                       layout_keyboard=None, body_ready=None):
    wait_for = fixtures["wait_for"]

    def text(selector):
        return driver.execute("return document.querySelector(arguments[0]).textContent", [selector])

    def visible(selector):
        return driver.execute("return !!document.querySelector(arguments[0]).getClientRects().length", [selector])

    def click_ready(selector):
        wait_for(lambda: driver.execute("return !document.querySelector(arguments[0]).disabled", [selector]),
                 f"{selector} did not become actionable")
        click_card_control(driver, selector)

    wait_for(lambda: visible("#eva-open"), "the Eva work-card entry did not appear")
    if layout_keyboard:
        wait_for(lambda: driver.execute("return document.hasFocus()"),
                 "installing the native expression stage removed initial WebKit keyboard focus")
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the integrated shell did not activate")
    if body_ready:
        # Output migration needs a resident body. Typing and selecting text
        # can make it retreat, and a narrow card then covers the whole pane.
        wait_for(body_ready, "Eva did not present in the uncovered terminal")
    marker = WORK_CARD_MARKER
    driver.type("#ime-input", "evatest\ue007")
    wait_for(lambda: f"cursor row 1, column {len(marker) + 1}" in driver.execute(fixtures["READ"])["cursor"],
             "the acknowledged selection fixture did not paint")
    x, y = driver.execute("""
        const rect = document.querySelector('#active-pane canvas').getBoundingClientRect();
        return [Math.floor(rect.left + 6), Math.floor(rect.top + 12)];
    """)
    driver.command("POST", "/actions", {"actions": [{
        "type": "pointer", "id": "eva-selection-pointer", "parameters": {"pointerType": "mouse"},
        "actions": [
            {"type": "pointerMove", "duration": 0, "x": x, "y": y},
            {"type": "pointerDown", "button": 0},
            {"type": "pointerMove", "duration": 120, "x": x + (len(marker) - 1) * 12, "y": y},
            {"type": "pointerUp", "button": 0},
        ],
    }]})
    wait_for(lambda: driver.execute("return !document.querySelector('#copy-selection').disabled"),
             "the native pointer selection did not settle")
    driver.click("#eva-open")
    wait_for(lambda: text("#eva-status") == "Ask Eva", "the coordinator did not admit the work card")
    click_ready("#eva-review-selection")
    wait_for(lambda: text("#eva-selection-text") == marker, "the Rust bridge rejected the exact canvas selection")
    if layout_keyboard:
        driver.type("#eva-message", "Explain this output.")
        layout_keyboard("key", "shift+Return")
        wait_for(lambda: driver.execute("return document.querySelector('#eva-message').value") == "Explain this output.\n",
                 "native Shift+Enter did not insert one newline in the Eva message")
        driver.type("#eva-message", "Use a second line.")
        assert driver.execute("return document.querySelector('#eva-message').value") == "Explain this output.\nUse a second line."
        assert not driver.execute("return document.querySelector('#eva-replies').childElementCount")
        layout_keyboard("key", "Return")
    else:
        driver.type("#eva-message", "Explain this output.")
        click_ready("#eva-send")
    try:
        wait_for(lambda: "Local companion mode" in text("#eva-replies"), "the explicit dialogue did not receive its offline reply")
    except AssertionError:
        print("Eva send state:", driver.execute("""
            const input = document.querySelector('#eva-message');
            return {status: document.querySelector('#eva-status').textContent, mode: document.querySelector('#eva-send-mode').value,
                focus: document.activeElement.id, disabled: document.querySelector('#eva-send').disabled,
                value: input.value};
        """), flush=True)
        raise
    assert not visible("#eva-selection"), "an already-sent selection remained approved"

    driver.click("#eva-attention > summary")
    if proactivity:
        click_ready("#eva-task-suggestions")
        wait_for(lambda: text("#eva-task-suggestions") == "Resume suggestions for this task",
                 "the work card did not acknowledge the current task pause")
        click_ready("#eva-focus-suggestions")
        wait_for(lambda: text("#eva-focus-suggestions") == "End focus",
                 "the work card did not acknowledge temporary focus")
    click_ready("#eva-watch")
    wait_for(lambda: "watching" in text("#eva-proposal-status"), "the local task watch did not activate")
    click_card_control(driver, "#eva-details > summary")
    driver.type("#eva-memory-key", "fixture-preference")
    driver.type("#eva-memory-value", "Check the short test first.")
    driver.click("#eva-memory-edit button[type=submit]")
    wait_for(lambda: "Check the short test first." in text("#eva-memory-review-text"),
             "the exact memory edit did not appear for approval")
    click_ready("#eva-memory-approve")
    wait_for(lambda: "Check the short test first." in text("#eva-memory-items"),
             "the approved memory did not appear in the selected scope")
    if keyboard:
        exercise_work_card_ime(driver, wait_for, keyboard)
    driver.type("#eva-message", "Retain this draft")
    driver.type("#eva-message", "\ue00c")
    wait_for(lambda: not visible("#eva-card"), "Escape did not close the work card")
    driver.type("#ime-input", "\ue007")
    if layout_keyboard:
        # Reserve the width for the 80-column terminal and Eva. Both the
        # workspace sidebar and the inspector otherwise consume pane space.
        if driver.execute("return document.querySelector('#terminal-sidebar-toggle').getAttribute('aria-expanded') === 'true'"):
            driver.click("#terminal-sidebar-toggle")
        if not driver.execute("return document.querySelector('#session-tools').open"):
            driver.click("#show-session-tools")
        if not driver.execute("return document.querySelector('#fit-size').checked"):
            driver.click("#fit-size")
        driver.click("#show-session-tools")
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-message').value") == "Retain this draft",
             "closing the card lost the draft")
    if proactivity:
        wait_for(lambda: "你让我盯着的" in text("#eva-attention-items"),
                 "temporary focus or task pause suppressed the requested local finish receipt")
        assert text("#eva-focus-suggestions") == "End focus"
        click_ready("#eva-focus-suggestions")
        wait_for(lambda: text("#eva-focus-suggestions") == "Focus for two hours",
                 "ending temporary focus was not acknowledged")
        assert text("#eva-task-suggestions") == "Resume suggestions for this task"
        click_ready("#eva-task-suggestions")
        wait_for(lambda: text("#eva-task-suggestions") == "Pause suggestions for this task",
                 "resuming suggestions for this task was not acknowledged")
    for width in (360, 720, 1280):
        resize_window(width)
        wait_for(lambda: driver.execute("return Math.abs(innerWidth - arguments[0]) <= 16", [width]),
                 f"Aether did not resize close to {width} logical pixels")
        assert driver.execute("""
            const element = document.querySelector('#eva-card');
            const card = element.getBoundingClientRect();
            const rail = document.querySelector('#workspace-nav').getBoundingClientRect();
            const header = document.querySelector('#app-header');
            return card.left >= rail.right && card.right <= innerWidth && card.width > 0 &&
                header.scrollWidth <= header.clientWidth && element.scrollWidth <= element.clientWidth &&
                element.contains(document.elementFromPoint(card.left + 5, card.top + 30));
        """), f"Eva work card overflow at width {width}"

    result = {
        "result": "passed", "native_selection_bytes": len(marker),
        "explicit_offline_reply": True, "task_watch_acquired": True, "explicit_memory_review": True,
        "escape_and_draft_restore": True, "logical_widths": [360, 720, 1280],
        "device_pixel_ratio": driver.execute("return window.devicePixelRatio"),
    }
    if keyboard:
        result["native_ime_preedit_enter_preserved"] = True
        result["input_method"] = "gtk-simple-unicode"
    if proactivity:
        result.update(temporary_focus=True, task_suggestion_pause=True, requested_task_receipt_preserved=True)
    if layout_keyboard:
        result.update(exercise_card_layout_keyboard(driver, fixtures, resize_window, layout_keyboard))
    return result


def exercise_failed_command_review(driver, fixtures):
    wait_for = fixtures["wait_for"]
    driver.type("#eva-message", "\ue00c")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-card').hidden"),
             "Escape did not return to the terminal")
    driver.type("#ime-input", "evafail\ue007")
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("""
        const button = document.querySelector('#eva-review-failed-command');
        return !button.hidden && !button.disabled;
    """), "the completed PTY failure did not update the open card")
    click_card_control(driver, "#eva-review-failed-command")
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#eva-selection').hidden &&
            document.querySelector('#eva-selection-text').textContent.trim() === arguments[0] &&
            document.querySelector('#eva-selection-title').textContent === 'Failed command output excerpt';
    """, [FAILED_COMMAND_MARKER]), "the current failure output was not presented for review")
    assert driver.execute("return document.querySelector('#eva-replies').childElementCount") == 0, \
        "reviewing a failure must not send a message"
    click_card_control(driver, "#eva-discard-selection")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-selection').hidden"),
             "discarding the failure excerpt left it approved")


def exercise_card_layout_keyboard(driver, fixtures, resize_window, keyboard):
    wait_for = fixtures["wait_for"]

    def card_mode():
        return driver.execute("""
            const main = document.querySelector('#terminal-main');
            if (!main.classList.contains('eva-open')) return 'closed';
            return main.classList.contains('eva-docked') ? 'docked' : 'full';
        """)

    assert card_mode() == "full", "1280px leaves fewer than 80 terminal columns beside the card"
    resize_window(1480)
    wait_for(lambda: card_mode() == "docked", "the card did not dock when the measured active viewport fit")
    dock = wait_for(lambda: driver.execute("""
        const rail = document.querySelector('#eva-card').getBoundingClientRect();
        const viewport = document.querySelector('#active-pane .viewport');
        const bounds = viewport.getBoundingClientRect(), style = getComputedStyle(viewport);
        const px = key => parseFloat(style[key]) || 0;
        const border = px('borderLeftWidth') + px('borderRightWidth');
        const usable = bounds.width - border - px('paddingLeft') - px('paddingRight')
            - Math.max(0, viewport.offsetWidth - viewport.clientWidth - border);
        const painted = Number(document.querySelector('#terminal-size').textContent.split(' × ')[0]);
        if (painted < 80 || painted !== Math.floor(usable / 12)) return null;
        return {width: Math.round(rail.width), cols: painted, separated: bounds.right <= rail.left};
    """), "native fitted columns did not settle in the docked viewport")
    assert 320 <= dock["width"] <= 420 and dock["separated"], dock

    driver.clear("#eva-message")
    for turn in range(5):
        driver.type("#eva-message", f"Reading test {turn}\ue007")
        wait_for(lambda i=turn: driver.execute("""
            const last = document.querySelector('#eva-replies article:last-child');
            return last?.textContent.includes(arguments[0]) && last?.querySelector('pre')?.hidden === false;
        """, [f"Reading test {i}"]), "the local reply did not reach the work card")
    older = driver.execute("""
        const replies = document.querySelector('#eva-replies');
        replies.scrollTop = 12;
        const article = replies.firstElementChild;
        return {id: article.dataset.turn, offset: article.getBoundingClientRect().top - replies.getBoundingClientRect().top,
                scrollable: replies.scrollHeight - replies.clientHeight > 40};
    """)
    assert older["scrollable"], older
    driver.type("#eva-message", "New local reply\ue007")
    wait_for(lambda: driver.execute("""
        const last = document.querySelector('#eva-replies article:last-child');
        return last?.textContent.includes('New local reply') && last?.querySelector('pre')?.hidden === false;
    """), "the new reply did not complete while viewing older text")
    anchored = driver.execute("""
        const replies = document.querySelector('#eva-replies');
        const article = [...replies.children].find(row => row.dataset.turn === arguments[0]);
        return {offset: article.getBoundingClientRect().top - replies.getBoundingClientRect().top,
                focus: document.activeElement.id, latest: !document.querySelector('#eva-latest').hidden};
    """, [older["id"]])
    assert abs(anchored["offset"] - older["offset"]) <= 1 and anchored["latest"], anchored
    assert anchored["focus"] == "eva-message", anchored

    click_card_control(driver, "#eva-close")
    resize_window(720)
    wait_for(lambda: abs(driver.execute("return innerWidth") - 720) <= 16, "the narrow terminal did not resize")
    if not driver.execute("return document.querySelector('#session-tools').open"):
        driver.click("#show-session-tools")
    if driver.execute("return document.querySelector('#fit-size').checked"):
        driver.click("#fit-size")
    for selector, value in (("#cols", "150"), ("#rows", "60")):
        driver.clear(selector)
        driver.type(selector, value)
    driver.click("#resize")
    wait_for(lambda: driver.execute("return document.querySelector('#terminal-size').textContent") == "150 × 60",
             "the scroll fixture did not resize the real terminal")
    driver.click("#show-session-tools")
    scroll = driver.execute("""
        const viewport = document.querySelector('#active-pane .viewport');
        viewport.scrollTop = 150;
        viewport.scrollLeft = 160;
        document.querySelector('#ime-input').focus({preventScroll: true});
        return [viewport.scrollTop, viewport.scrollLeft];
    """)
    assert all(axis > 100 for axis in scroll), scroll
    keyboard("key", "ctrl+shift+p")
    wait_for(lambda: driver.execute("return document.querySelector('#command-palette').open"), "the native command palette did not open")
    driver.type("#command-palette-query", "Ask Eva\ue007")
    wait_for(lambda: card_mode() == "full" and driver.execute("return document.activeElement.id === 'eva-message'"),
             "the explicit keyboard action did not open and focus the full-width card")
    assert driver.execute("return document.querySelector('#terminal-content').inert")
    wait_for(lambda: driver.execute("""
        const card = document.querySelector('#eva-card');
        const bounds = card.getBoundingClientRect();
        const header = document.querySelector('#app-header').getBoundingClientRect();
        return bounds.height > 0 && bounds.top >= Math.max(0, header.bottom) && bounds.bottom <= innerHeight;
    """), "the full-width work card expanded beyond the viewport")
    driver.type("#eva-message", "Unsent narrow draft")
    if not driver.execute("return document.querySelector('#eva-details').open"):
        click_card_control(driver, "#eva-details > summary")
    driver.execute("document.querySelector('#eva-history').focus({preventScroll: true})")
    keyboard("key", "Escape")
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#eva-details').open && !document.querySelector('#eva-card').hidden &&
            document.activeElement.matches('#eva-details > summary');
    """), "Escape did not close the innermost detail and keep the work card open")
    keyboard("key", "Escape")
    wait_for(lambda: card_mode() == "closed" and driver.execute("return document.activeElement.id === 'ime-input'"),
             "Escape did not close the card and restore the original terminal focus")
    assert driver.execute("""
        const viewport = document.querySelector('#active-pane .viewport');
        return [viewport.scrollTop, viewport.scrollLeft];
    """) == scroll, "covering the terminal changed its scroll position"
    driver.click("#eva-open")
    wait_for(lambda: card_mode() == "full" and driver.execute("""
        return document.activeElement.id === 'eva-message' && document.activeElement.value === 'Unsent narrow draft';
    """),
             "closing the full-width card lost its unsent draft")

    driver.click("#terminal-tab")
    wait_for(lambda: card_mode() == "closed" and driver.execute("""
        return !document.querySelector('#terminal-content').inert && document.activeElement.id === 'ime-input';
    """), "navigating to the terminal left it covered or without input focus")
    driver.click("#eva-open")
    wait_for(lambda: card_mode() == "full" and driver.execute("""
        return document.activeElement.id === 'eva-message' && document.activeElement.value === 'Unsent narrow draft';
    """), "switching back to Eva via the header lost the unsent draft")

    driver.execute("document.querySelector('#eva-details > summary').focus({preventScroll: true})")
    keyboard("key", "space")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-details').open"),
             "keyboard activation did not open the conversation controls")
    driver.type("#eva-send-mode", "\ue010")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-send-mode').value") == 'ctrl_enter',
             "the keyboard preference did not change")
    driver.clear("#eva-message")
    driver.type("#eva-message", "Control shortcut")
    keyboard("key", "Return")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-message').value") == "Control shortcut\n",
             "changing the shortcut to Ctrl+Enter did not turn Enter into a newline")
    keyboard("key", "ctrl+Return")
    wait_for(lambda: not driver.execute("return document.querySelector('#eva-message').value"),
             "the configured Ctrl+Enter shortcut did not send")

    resize_window(1480)
    wait_for(lambda: card_mode() == "docked", "the wide terminal did not regain its docked work card")
    driver.click("#new-local-tab")
    wait_for(lambda: not driver.execute("return document.querySelector('#split-local').disabled"), "a second local terminal did not open")
    driver.click("#split-local")
    wait_for(lambda: card_mode() == "full", "the card kept docking after the primary pane lost its 80-column capacity")
    return {"measured_dock": dock, "split_width_forces_full_card": True, "shift_enter_newline": True,
            "enter_sends": True, "ctrl_enter_preference": True, "escape_restores_terminal_focus": True,
            "narrow_terminal_scroll_and_draft_preserved": True, "narrow_card_stays_in_viewport": True,
            "new_reply_preserves_history_read_position": True}


def exercise_work_card_ime(driver, wait_for, keyboard):
    driver.click("#eva-message")
    driver.execute("""
        const input = document.querySelector('#eva-message');
        input.dataset.compositionStarts = 0;
        input.dataset.compositionEnds = 0;
        input.addEventListener('compositionstart', () => input.dataset.compositionStarts++);
        input.addEventListener('compositionend', () => input.dataset.compositionEnds++);
    """)

    def composition():
        return driver.execute("""
            const input = document.querySelector('#eva-message');
            return {starts: Number(input.dataset.compositionStarts), ends: Number(input.dataset.compositionEnds),
                    turns: document.querySelectorAll('#eva-replies article').length, value: input.value};
        """)

    before = composition()
    keyboard("key", "ctrl+shift+u", "4", "f", "6", "0")
    wait_for(lambda: composition()["starts"] > before["starts"], "Native preedit did not start in the Eva composer")
    keyboard("key", "Return")
    wait_for(lambda: composition()["ends"] > before["ends"], "Native Enter did not end preedit")
    time.sleep(.4)
    assert composition()["turns"] == before["turns"], "native Enter sent the unfinished composition"
    wait_for(lambda: composition()["value"] == "你", "Native input did not commit the exact Chinese character")
    assert composition()["turns"] == before["turns"], "confirming the IME candidate sent the message"
    driver.clear("#eva-message")


def exercise_work_card_handoff(driver, fixtures, profile, repository, command, *, project=False, recipe=None):
    wait_for = fixtures["wait_for"]
    if recipe is None:
        command("git", "init", "-q", str(repository))
        command("git", "-C", str(repository), "-c", "user.name=Eva Fixture",
                "-c", "user.email=eva-fixture@example.test", "commit", "-q", "--allow-empty", "-m", "Fixture")
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the integrated shell did not activate")
    driver.type("#ime-input", "false\ue007")

    def failed_command():
        ledger = profile / "dialogue-index.json"
        if ledger.is_file():
            return next((row for row in json.loads(ledger.read_text())["results"]
                         if row["status"] == "failed" and row["host_id"].startswith("aether-")), None)

    fact = wait_for(failed_command, "the local shell did not report a failed command")
    target = "task:" + fact["task_id"]
    summary = "Investigate the failed fixture command"
    if recipe is not None:
        summary += ". Review the fixture approval."
    outcome = {
        "mode": "offer_help", "utterance": "The command failed. I can prepare a repair draft.",
        "gesture": None, "attention_ref": target,
        "evidence_refs": [f"evt:{target}:{fact['revision']}:failed"],
        "proposal": {"kind": "offer_agent_task", "target_ref": target,
                     "summary": summary},
        "memory_candidates": [], "explanation": "The terminal reported a failed exit status.",
    }
    (profile / "provider-fixture-responses.json").write_text(json.dumps([{
        "status": 200, "body": {
            "id": "fixture-response", "status": "completed", "output": [
                {"type": "message", "role": "assistant", "status": "completed",
                 "content": [{"type": "output_text", "text": json.dumps(outcome)}]},
            ], "usage": {"input_tokens": 1800, "output_tokens": 400, "total_tokens": 2200},
        },
    }]))
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-status').textContent") == "Ask Eva",
             "the coordinator did not admit the work card")
    driver.type("#eva-message", "Make a repair task draft for the failed command.")
    driver.click("#eva-send")
    driver.click("#eva-attention > summary")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-attention-items').textContent.includes('Apply suggestion')"),
             "the grounded task proposal did not appear")
    driver.click("#eva-attention-items button")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-attention-items').textContent.includes('Open task composer')"),
             "the approved handoff did not appear")
    driver.click("#eva-attention-items button")
    wait_for(lambda: driver.execute("""
        const repository = document.querySelector('#native-repository');
        return document.querySelector('#native-goal').value.includes('Investigate the failed fixture command') &&
            document.querySelector('#native-start').disabled && !repository.disabled &&
            repository.getClientRects().length > 0
    """), "the real task composer did not receive the reviewed draft", timeout=24)
    driver.click("#native-repository", trace_hit=True)
    driver.type("#native-repository", str(repository))
    if recipe is not None:
        driver.type("#native-verification-recipe", recipe)
    driver.click("#native-save-draft")
    wait_for(lambda: driver.execute("return document.querySelector('#native-status').textContent.includes('Task draft saved')"),
             "the Workspace owner did not save the native task draft", timeout=24)

    def binding():
        ledger = json.loads((profile / "operations.json").read_text())
        return next((row for row in ledger["records"]
                     if row["op"]["tool"] == "agent.handoff" and row["binding"]["created"]), None)

    record = wait_for(binding, "the coordinator did not bind the saved draft to the same handoff")
    assert record["op"]["receipt"] is None, "saving a draft cannot report task completion"
    if recipe is not None:
        return record
    result = {"result": "passed", "provider": "fixture", "native_task_draft_bound": True, "task_started": False}
    if project:
        result.update(exercise_workspace_project(driver, fixtures, profile, fact))
    return result


def exercise_workspace_project(driver, fixtures, profile, original):
    wait_for = fixtures["wait_for"]
    def pending_task():
        return driver.execute("return document.querySelector('#eva-attention-items [data-native-task]')?.textContent") or ""

    def snapshot():
        return driver.command("POST", "/execute/async", {"script": """
            const done = arguments[0];
            window.__TAURI__.core.invoke('eva_work_card', {action: {operation: 'snapshot'}}).then(done);
        """, "args": []})

    task_title = driver.execute("return document.querySelector('#native-task-title').textContent")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-card').hidden && document.querySelector('#eva-open').textContent === 'Ask Eva (1)';
    """), "the closed Eva work card did not update its badge after saving a native task")
    driver.click("#eva-open")
    wait_for(lambda: task_title in pending_task() and "Waiting for you to start" in pending_task(),
             "the verified local draft did not appear in attention")
    assert driver.execute("return document.querySelector('#eva-open').textContent === 'Ask Eva (1)'")
    forged_task = driver.command("POST", "/execute/async", {"script": """
        const done = arguments[0];
        window.__TAURI__.core.invoke('workspace_native', {request: 1, action: {
            operation: 'open_eva_attention', ticket: '00000000-0000-0000-0000-000000000000'
        }}).then(() => done('unexpected success'), error => done(String(error)));
    """, "args": []})
    assert "Refresh the list" in forged_task, forged_task
    old_ticket = driver.command("POST", "/execute/async", {"script": """
        const done = arguments[0];
        window.__TAURI__.core.invoke('eva_task_attention_list').then(list => done(list.items[0].ticket));
    """, "args": []})
    driver.click("#eva-close")
    if driver.execute("return document.querySelector('#terminal-tools').dataset.center === 'workspace-native'"):
        driver.click("#center-all")
    driver.click("#workspace-mission > summary")
    wait_for(lambda: driver.execute("return !document.querySelector('#mission-new').disabled"),
             "the saved task did not become an eligible Mission source")
    driver.type("#mission-title", "Eva fixture project")
    driver.type("#mission-goal", "Prove the native project choice.")
    driver.type("#mission-repository", "fixture/project")
    driver.click("#mission-new")
    wait_for(lambda: driver.execute("return document.querySelector('#mission-selected-title').textContent === 'Eva fixture project'"),
             "Workspace did not save the project and its durable task link")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-open').textContent === 'Ask Eva'"),
             "the closed Eva badge did not remove the task after its project membership changed")
    driver.click("#eva-open")
    wait_for(lambda: not pending_task(), "a task linked to a Mission appeared outside that project")
    driver.click("#eva-details > summary")
    forged = driver.command("POST", "/execute/async", {"script": """
        const done = arguments[0];
        window.__TAURI__.core.invoke('eva_workspace_projects', {
            action: {operation: 'bind', ticket: '00000000-0000-0000-0000-000000000000'}
        }).then(() => done('unexpected success'), error => done(String(error)));
    """, "args": []})
    assert "project list changed" in forged, forged
    driver.click("#eva-project-list")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-project-choices').options.length === 2"),
             "Eva did not offer the project proved by the local Workspace owner")
    driver.type("#eva-project-choices", "\ue010")
    wait_for(lambda: driver.execute("return !document.querySelector('#eva-project-bind').disabled"),
             "the project choice did not become actionable")
    click_card_control(driver, "#eva-project-bind")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-sources').textContent.includes('Project · Eva fixture project')"),
             "the explicit project was not bound to this terminal pane")
    assert not driver.execute("return document.querySelector('#eva-memory-scope option[value=project]').hidden")
    stale_task = driver.command("POST", "/execute/async", {"script": """
        const [ticket, done] = arguments;
        window.__TAURI__.core.invoke('workspace_native', {request: 1, action: {
            operation: 'open_eva_attention', ticket
        }}).then(() => done('unexpected success'), error => done(String(error)));
    """, "args": [old_ticket]})
    assert "Refresh the list" in stale_task, stale_task
    wait_for(lambda: task_title in pending_task(), "the verified project task was omitted from attention")
    driver.click("#eva-close")
    driver.click("#native-detach")
    wait_for(lambda: driver.execute("return document.querySelector('#native-view').hidden"),
             "the previous native task detail did not detach")
    driver.click("#eva-open")
    wait_for(lambda: task_title in pending_task() and driver.execute("""
        return document.querySelector('#eva-attention-items [data-native-task] button')?.disabled === false;
    """), "the verified project task did not become actionable after refreshing its attention item")
    click_card_control(driver, "#eva-attention-items [data-native-task] button")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-card').hidden && !document.querySelector('#native-view').hidden &&
            document.querySelector('#native-status').textContent === 'Task draft saved. Open Task queue to review its readiness.' &&
            document.querySelector('#native-stop').disabled && document.querySelector('#native-start').disabled;
    """), "the attention item did not open the existing read-only native task detail")
    driver.click("#native-detach")
    wait_for(lambda: driver.execute("return document.querySelector('#native-view').hidden"),
             "the read-only native task detail did not detach")
    driver.click("#terminal-tab")
    driver.type("#ime-input", "false\ue007")

    def project_fact():
        rows = json.loads((profile / "dialogue-index.json").read_text())["results"]
        return next((row for row in rows if row["task_id"] != original["task_id"] and row["status"] == "failed"
                     and (row["project_id"] or "").startswith("mission:")), None)

    bound = wait_for(project_fact, "the next command did not enter the verified project scope")
    stored = json.loads((profile / "task-authority.json").read_text())["tasks"]
    assert stored[original["task_id"]]["project"] is None, "the earlier command was incorrectly reassigned"
    assert stored[bound["task_id"]]["project"] == bound["project_id"]
    driver.click("#eva-open")
    assert "Memory ·" not in driver.execute("return document.querySelector('#eva-sources').textContent")
    for scope in ("task", "project", "global"):
        driver.click(f"#eva-memory-source-{scope}")
    driver.click("#eva-memory-use")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-sources').textContent.includes('Memory · current task, current project, global')"),
             "Eva did not confirm the three explicitly selected memory sources")
    driver.click("#eva-memory-stop")
    wait_for(lambda: not driver.execute("return document.querySelector('#eva-sources').textContent.includes('Memory ·')"),
             "Eva did not remove the reply memory sources")
    driver.click("#eva-memory-source-global")
    driver.click("#eva-memory-use")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-sources').textContent.includes('Memory · global')"),
             "Eva did not confirm the global memory source independently")
    previous_conversation = snapshot()["conversation_id"]
    driver.click("#eva-new")
    wait_for(lambda: (state := snapshot())["conversation_id"] != previous_conversation and
             not state["memory_sources_pending"], "the new conversation was not confirmed")
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#eva-sources').textContent.includes('Memory ·')
            && !document.querySelector('#eva-memory-source-global').checked
            && !document.querySelector('#eva-memory-source-global').disabled;
    """), "Eva kept the approved memory source after starting a new conversation")
    driver.click("#eva-close")
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("return document.activeElement.id === 'eva-message'"),
             "the confirmed conversation did not regain composer focus")
    driver.click("#eva-memory-source-global")
    wait_for(lambda: not driver.execute("return document.querySelector('#eva-memory-use').disabled"),
             "Eva did not finish clearing the previous conversation's memory sources")
    driver.click("#eva-memory-use")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-sources').textContent.includes('Memory · global')"),
             "Eva did not confirm the global source in the new conversation")
    driver.click("#eva-project-clear")
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#eva-sources').textContent.match(/Memory ·|Project ·/)
            && !document.querySelector('#eva-memory-source-global').checked;
    """), "Eva kept an approved memory source after leaving the project context")
    return {"workspace_project_bound": True, "forged_project_ticket_refused": True,
            "native_attention_count_and_read_only_detail": True, "forged_attention_ticket_refused": True,
            "closed_attention_badge_updates_on_workspace_changes": True,
            "stale_attention_ticket_refused": True,
            "native_attention_respects_project_membership": True,
            "earlier_task_scope_preserved": True, "explicit_combined_memory_sources": True,
            "memory_sources_cleared_on_new_conversation": True, "memory_sources_cleared_on_project_switch": True}


def exercise_closed_workspace_badge(driver, fixtures, repository, command):
    wait_for = fixtures["wait_for"]
    command("git", "init", "-q", str(repository))
    command("git", "-C", str(repository), "-c", "user.name=Eva Fixture",
            "-c", "user.email=eva-fixture@example.test", "commit", "-q", "--allow-empty", "-m", "Fixture")
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the local terminal did not activate")
    if not driver.execute("return document.querySelector('#terminal-tools').open"):
        driver.click("#show-workspace-tools")
    driver.click("#agent-workspace > summary")
    driver.click("#workspace-native > summary")
    wait_for(lambda: driver.execute("return !document.querySelector('#native-save-draft').disabled"),
             "the native draft editor did not open")
    assert driver.execute("return document.querySelector('#eva-card').hidden && document.querySelector('#eva-open').textContent === 'Ask Eva'")
    driver.type("#native-title", "Closed-card fixture")
    driver.type("#native-repository", str(repository))
    driver.type("#native-goal", "Review this local draft without starting the task.")
    driver.click("#native-save-draft")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-card').hidden && document.querySelector('#eva-open').textContent === 'Ask Eva (1)';
    """), "the badge did not update before the Eva card had ever been opened", timeout=24)
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-attention-items [data-native-task]')?.textContent.includes('Closed-card fixture');
    """), "the closed-card count did not correspond to the saved native task")
    return {"result": "passed", "closed_badge_before_first_open": True, "task_started": False}


def exercise_external_workspace_badge(driver, fixtures, root, command, endpoint):
    wait_for = fixtures["wait_for"]
    repo, worktree = root / "external-repository", root / "managed" / "external-worktree"
    repo.mkdir(mode=0o700)
    worktree.parent.mkdir(mode=0o700)
    command("git", "init", "-q", str(repo))
    (repo / "fixture.txt").write_text("A draft saved in a separate Workspace client.\n")
    command("git", "-C", str(repo), "add", "fixture.txt")
    command("git", "-C", str(repo), "-c", "user.name=Eva Fixture",
            "-c", "user.email=eva-fixture@example.test", "-c", "commit.gpgsign=false",
            "commit", "-q", "-m", "Fixture")
    baseline = command("git", "-C", str(repo), "rev-parse", "HEAD")
    command("git", "-C", str(repo), "worktree", "add", "-q", "-b", "eva-external-badge", str(worktree))
    profile = root / "external-task-profile.toml"
    profile.write_text("# Private Workspace fixture\n")
    profile.chmod(0o600)
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the local terminal did not activate")
    assert driver.execute("""
        return document.querySelector('#eva-card').hidden && document.querySelector('#eva-open').textContent === 'Ask Eva';
    """)
    title, task = "External Workspace fixture", str(uuid.uuid4())
    now = time.time_ns() // 1_000_000
    began = time.monotonic_ns()
    saved = fixtures["workspace_command"](endpoint, "SaveNativeDraft", {"draft": {
        "namespace": "aether:workspace-native", "source_profile": str(profile),
        "task": {
            "id": task, "title": title, "provider": "claude", "status": "created",
            "repo_root": str(repo), "worktree_path": str(worktree), "branch": "eva-external-badge",
            "base_commit": baseline, "source": None, "source_context": None,
            "brief": {"goal": "Review the externally saved draft", "validation": None},
            "created_at_ms": now, "updated_at_ms": now,
        },
    }})
    acknowledged = time.monotonic_ns()
    if "Ok" not in saved:
        raise RuntimeError(f"The private Workspace rejected the fixture draft: {saved}")
    native = saved["Ok"]["Native"]
    snapshot = native["snapshot"]
    assert snapshot["task"]["id"] == task and snapshot["saved_draft"] and not snapshot["live"]
    assert native["control"] is None
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-card').hidden && document.querySelector('#eva-open').textContent === 'Ask Eva (1)';
    """), "the closed Eva badge did not wake after the independent Workspace save")
    observed = time.monotonic_ns()
    screenshot = root / "external-workspace-badge.png"
    command("import", "-window", "root", str(screenshot))
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#eva-attention-items [data-native-task]')?.textContent.includes(arguments[0]);
    """, [title]), "the closed-card badge did not correspond to the independent draft")
    after = fixtures["workspace_command"](endpoint, "InspectNative", {"id": snapshot["id"]})["Ok"]["Native"]
    assert after["control"] is None and after["snapshot"]["sequence"] == snapshot["sequence"]
    assert after["snapshot"]["task"]["status"] == "created" and not after["snapshot"]["live"]
    return {"result": "passed", "closed_badge_before_first_open": True,
            "saved_outside_webview": True, "task_started": False, "control_acquired": False,
            "task_id": task, "task_incarnation": snapshot["incarnation"], "task_sequence": snapshot["sequence"],
            "screenshot": screenshot.name, "screenshot_sha256": hashlib.sha256(screenshot.read_bytes()).hexdigest(),
            "request_to_widget_ms": (observed - began) / 1e6,
            "ack_to_widget_ms": (observed - acknowledged) / 1e6}


def exercise_reply_code(driver, fixtures, profile, read_clipboard):
    wait_for = fixtures["wait_for"]
    prose = "Display this example with <b>literal markup</b>."
    code = "printf '%s\\n' '<b>display only</b>'\n  # keep this indentation"
    outcome = {
        "mode": "reply", "utterance": f"{prose}\n\n```sh\n{code}\n```", "gesture": None,
        "attention_ref": None, "evidence_refs": [], "proposal": None, "memory_candidates": [],
        "explanation": "A display-only example for the requested reply.",
    }
    (profile / "provider-fixture-responses.json").write_text(json.dumps([{
        "status": 200, "body": {"id": "literal-code-fixture", "status": "completed", "output": [
            {"type": "message", "role": "assistant", "status": "completed",
             "content": [{"type": "output_text", "text": json.dumps(outcome)}]},
        ], "usage": {"input_tokens": 1800, "output_tokens": 400, "total_tokens": 2200}},
    }]))
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the local terminal did not activate")
    driver.click("#eva-open")
    wait_for(lambda: driver.execute("return document.querySelector('#eva-status').textContent === 'Ask Eva'"),
             "the coordinator did not admit the code reply work card")
    driver.type("#eva-message", "Show an example as display-only code.\ue007")
    wait_for(lambda: driver.execute("return !!document.querySelector('#eva-replies .eva-code-block')"),
             "the fixture reply did not render a typed code block")
    collapsed = driver.execute("""
        const replies = document.querySelector('#eva-replies');
        const block = replies.querySelector('.eva-code-block');
        const summary = block.querySelector('summary');
        return {open: block.open, height: block.getBoundingClientRect().height,
                summaryHeight: summary.getBoundingClientRect().height,
                literalProse: replies.textContent.includes(arguments[0]), markup: !!replies.querySelector('b')};
    """, [prose])
    assert not collapsed["open"] and collapsed["height"] - collapsed["summaryHeight"] <= 24, collapsed
    assert collapsed["literalProse"] and not collapsed["markup"], collapsed
    click_card_control(driver, "#eva-replies .eva-code-block > summary")
    assert driver.execute("""
        const block = document.querySelector('#eva-replies .eva-code-block');
        return block.open && !!block.querySelector('code').getClientRects().length &&
            block.querySelector('code').textContent === arguments[0] &&
            block.querySelectorAll('button').length === 1;
    """, [code]), "the expanded code lost its exact formatting or acquired an extra action"
    click_card_control(driver, "#eva-replies .eva-code-block button")
    wait_for(lambda: read_clipboard() == code, "Copy code did not write the exact code to the native clipboard")
    return {"result": "passed", "provider": "fixture", "display_only_code": True,
            "literal_markup_preserved": True, "code_starts_collapsed": True, "native_code_copied_exactly": True}


def measure_idle(pid, seconds, started_path, binary, executable_sha):
    clock_ticks = os.sysconf("SC_CLK_TCK")
    executable = Path(f"/proc/{pid}/exe")

    def executable_identity(path):
        stat = path.stat()
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns

    expected = executable_identity(binary)

    def verify_executable():
        if executable_identity(executable) != expected:
            raise RuntimeError("the sampled process executable does not match the verified Aether binary")

    def descendants():
        members = {}
        pending = [pid]
        seen = {pid}
        while pending:
            current = pending.pop()
            try:
                for thread in Path(f"/proc/{current}/task").iterdir():
                    try:
                        children = {int(value) for value in (thread / "children").read_text().split()}
                    except FileNotFoundError:
                        continue
                    pending.extend(children - seen)
                    seen.update(children)
                if current != pid:
                    stat = Path(f"/proc/{current}/stat").read_text()
                    header, fields = stat.rsplit(")", 1)
                    fields = fields.split()
                    try:
                        identity = executable_identity(Path(f"/proc/{current}/exe"))
                    except PermissionError:
                        identity = None
                    members[current] = (header.partition("(")[2], fields[19], identity,
                                        int(fields[11]) + int(fields[12]))
            except FileNotFoundError:
                continue
        return members

    def sample():
        fields = (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()
        switches = {}
        for thread in (Path("/proc") / str(pid) / "task").iterdir():
            try:
                counts = [int(line.split(":", 1)[1].strip()) for line in
                          (thread / "status").read_text().splitlines() if "_ctxt_switches:" in line]
            except FileNotFoundError:
                continue
            switches[thread.name] = sum(counts)
        return int(fields[11]) + int(fields[12]), switches, fields[19]

    verify_executable()
    before, previous, start_ticks = sample()
    child_before = descendants()
    load_before = os.getloadavg()
    start = time.monotonic()
    start_marker = {"pid": pid, "start_ticks": start_ticks, "started_unix_ns": time.time_ns(),
                    "start_monotonic_seconds": start,
                    "descendants": [{"pid": pid, "name": item[0], "start_ticks": item[1]}
                                    for pid, item in sorted(child_before.items())]}
    started_path.write_text(json.dumps(start_marker, indent=2) + "\n")
    time.sleep(seconds)
    elapsed = time.monotonic() - start
    after, current, end_ticks = sample()
    verify_executable()
    if end_ticks != start_ticks:
        raise RuntimeError("the Aether process changed during the idle sample")
    switches = sum(value - previous.get(thread, 0) for thread, value in current.items())
    child_after = descendants()
    stable_children = []
    for child_pid, (name, stamp, identity, ticks) in sorted(child_after.items()):
        earlier = child_before.get(child_pid)
        if earlier is None or earlier[:3] != (name, stamp, identity) or ticks < earlier[3]:
            continue
        child_sha = None
        if identity == expected:
            child_sha = executable_sha
        elif identity is not None:
            child_executable = Path(f"/proc/{child_pid}/exe")
            try:
                child_bytes = child_executable.read_bytes()
                if executable_identity(child_executable) == identity:
                    child_sha = hashlib.sha256(child_bytes).hexdigest()
            except (FileNotFoundError, PermissionError):
                pass
        stable_children.append({"pid": child_pid, "name": name, "start_ticks": stamp,
                                "executable_sha256": child_sha,
                                "cpu_ticks_before": earlier[3], "cpu_ticks_after": ticks,
                                "cpu_percent_one_core": (ticks - earlier[3]) * 100 / clock_ticks / elapsed})
    return {"elapsed_seconds": elapsed, "process_cpu_percent_one_core": 100 * (after - before) / clock_ticks / elapsed,
            "process_context_switches_per_second": switches / elapsed,
            "start_monotonic_seconds": start, "started_unix_ns": start_marker["started_unix_ns"],
            "measured_process_pid": pid, "measured_process_start_ticks": start_ticks,
            "measured_executable_sha256": executable_sha, "clock_ticks_per_second": clock_ticks,
            "cpu_ticks_before": before, "cpu_ticks_after": after,
            "stable_child_processes": stable_children,
            "all_child_identities_stable": len(stable_children) == len(child_before) == len(child_after),
            "load_before": load_before, "load_after": os.getloadavg()}


def prepare_input_witness(launch, root, probe, samples, stage_timing=False):
    directory = root / "input-witness"
    directory.mkdir(mode=0o700)
    command = [sys.executable, str(probe), "witness", str(directory), "--samples", str(samples)]
    if stage_timing:
        command.append("--stage-timing")
    executable = launch / "evapixel"
    executable.write_text(f"#!/bin/sh\nexec {shlex.join(command)}\n")
    executable.chmod(0o700)
    return directory


def prepare_performance_wm(jwm, root, env):
    env["LP_NUM_THREADS"] = "2"
    subprocess.run([jwm, "--backend", "x11rb", "--gen-config"], cwd=root, env=env,
                   check=True, capture_output=True, timeout=10)
    config = Path(env["XDG_CONFIG_HOME"]) / "jwm" / "config_x11.toml"
    text = config.read_text()
    for section, settings in (("status_bar", {"show_bar": "false", "name": '"/bin/false"'}),
                              ("desktop_shell", {"enabled": "false"})):
        match = re.search(rf"(?ms)^\[{section}\]\n(.*?)(?=^\[|\Z)", text)
        if not match and section == "desktop_shell":
            text += "\n[desktop_shell]\nenabled = false\n"
            continue
        if not match:
            raise RuntimeError(f"generated JWM configuration is missing [{section}]")
        body = match[1]
        for name, value in settings.items():
            body, count = re.subn(rf"(?m)^{name}\s*=.*$", f"{name} = {value}", body)
            if count != 1:
                raise RuntimeError(f"generated JWM configuration is missing {section}.{name}")
        text = text[:match.start(1)] + body + text[match.end(1):]
    config.write_text(text)


def exercise_input_latency(driver, fixtures, command, jwm_command, spawn, profile, root,
                           witness, probe, samples, executable_sha, enabled, stage_timing=False,
                           *, display_observer=None):
    wait_for = fixtures["wait_for"]
    jwm_command("toggle_floating")
    driver.command("POST", "/window/rect", {"width": 1540, "height": 1180})
    driver.click("#open-integrated")
    wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the performance PTY did not activate")
    if enabled:
        wait_for(lambda: json.loads((profile / "residence.json").read_text())["phase"] == "active",
                 "the measured Eva on window never proved native presentation")
    else:
        assert driver.execute("return document.querySelector('#eva-open').hidden")
        assert json.loads((profile / "residence.json").read_text())["possible_body"] is None

    driver.click("#show-session-tools")
    for selector, value in (("#cols", "120"), ("#rows", "40")):
        driver.clear(selector)
        driver.type(selector, value)
    driver.click("#resize")
    geometry = wait_for(lambda: driver.execute("""
        const canvas = document.querySelector('#active-pane canvas');
        const bounds = canvas.getBoundingClientRect();
        if (document.querySelector('#terminal-size').textContent !== '120 × 40' ||
            bounds.width !== 1440 || bounds.height !== 960) return null;
        return {canvas_size: [bounds.width, bounds.height], dpr: devicePixelRatio,
                viewport: [innerWidth, innerHeight]};
    """), "the active canvas did not paint the 120 × 40 performance grid")
    driver.click("#show-session-tools")
    driver.type("#ime-input", "evapixel\ue007")
    wait_for((witness / "pixel-ready").is_file, "the real PTY did not acknowledge the witness geometry")
    window = command("xdotool", "getactivewindow")
    pid = command("xdotool", "getwindowpid", window)
    if stage_timing:
        fields = dict(line.split("=", 1) for line in command("xdotool", "getwindowgeometry", "--shell", window).splitlines()
                      if "=" in line)
        geometry["native_window_dimensions"] = [int(fields["WIDTH"]), int(fields["HEIGHT"])]
    output = root / "key-to-pixel.json"
    stages = ["--stage-timing"] if stage_timing else []
    if display_observer:
        display_observer("before", command, jwm_command, window)
    observer = spawn("input-observer", sys.executable, str(probe), "measure", witness,
                     "--samples", str(samples), "--window-id", window, "--host-pid", pid,
                     "--binary-sha256", executable_sha, "--output", output, *stages)
    if observer.wait(timeout=30 + samples * 2) != 0:
        error = json.loads(output.read_text()).get("error") if output.is_file() else (root / "input-observer.log").read_text()
        raise RuntimeError(f"the X11 key-to-pixel observer failed: {error}")
    if display_observer:
        display_observer("after", command, jwm_command, window)
    receipt = json.loads(output.read_text())
    assert receipt["actual_grid"] == [120, 40] and len(receipt["elapsed_ns"]) == samples
    if stage_timing and len(receipt.get("stage_timing", [])) != samples:
        raise RuntimeError("the X11 observer did not bind every PTY dispatch to its visible pixel")
    return {"result": "passed", "eva_enabled": enabled, "geometry": geometry, "probe": receipt}


def stop_private_workspace(root, binary):
    # The workspace host deliberately survives the GUI in its own session.
    # End only this fixture's host, whose state and executable are both known.
    state = b"JTERM_WORKSPACE_STATE_DIR=" + os.fsencode(root / "XDG_STATE_HOME/jterm/agent-workspace")
    for process in Path("/proc").glob("[0-9]*"):
        with contextlib.suppress(FileNotFoundError, PermissionError, ProcessLookupError):
            executable = process / "exe"
            if not executable.samefile(binary):
                continue
            fd = os.pidfd_open(int(process.name))
            try:
                args = (process / "cmdline").read_bytes().split(b"\0")
                if args[1:] != [b"--jterm-session-host", b""]:
                    continue
                env = (process / "environ").read_bytes().split(b"\0")
                if state in env and executable.samefile(binary):
                    signal.pidfd_send_signal(fd, signal.SIGTERM)
            finally:
                os.close(fd)


def run(args, *, pixel_timing=None):
    fixtures = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
    companion = runpy.run_path(str(Path(__file__).with_name("test-wayland-ime.py")))["exercise_companion"]
    wait_for = fixtures["wait_for"]
    external_badge = getattr(args, "work_card_external_badge", False)
    compact_body = getattr(args, "compact_body", False)
    compact_peer = getattr(args, "compact_peer_forge", None)
    native_animation = getattr(args, "native_animation", False)
    env = {name: os.environ[name] for name in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "PATH")}
    binary, daemon, jwm, jsh = (path.resolve(strict=True) for path in (args.binary, args.daemon, args.jwm, args.jsh))
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=False)
    launch = root / "bin"
    launch.mkdir(mode=0o700)
    (launch / "jsh").symlink_to(jsh)
    if args.work_card:
        prepare_work_card_fixture(launch)
    if args.key_to_pixel:
        probe = args.key_to_pixel.resolve(strict=True)
        witness = prepare_input_witness(launch, root, probe, args.input_samples, args.input_stage_timing)
    profile = root / "profile"
    profile.mkdir(mode=0o700)
    env.update(PATH=f"{launch}:{env['PATH']}", GDK_BACKEND="x11", LC_ALL="C.UTF-8", NO_AT_BRIDGE="0",
               GDK_SCALE=str(args.gdk_scale),
               XDG_SESSION_ID="aether-x11-qa", AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", TAURI_WEBVIEW_AUTOMATION="true", LIBGL_ALWAYS_SOFTWARE="1",
               GSETTINGS_BACKEND="memory", GSK_RENDERER="cairo", JWM_COMPOSITOR="1", JWM_COMPOSITOR_API="glx",
               JWM_X11_FRAME_SYNC="0" if args.without_frame_feedback else "1")
    if native_animation:
        env["EVA_COMPANION_NATIVE_TRACE"] = "1"
    if args.work_card_handoff or args.work_card_handoff_verify or args.work_card_project or args.work_card_code:
        config = profile / "provider.json"
        config.write_text(json.dumps({
            "enabled": True, "provider": "openai_responses",
            "endpoint": "https://api.openai.com/v1/responses", "model": "gpt-6.1-sol",
            "structured_outputs": True, "max_output_tokens": 1024, "timeout_ms": 5000,
            "max_requests_per_session": 8,
            "decision": "v2", "reasoning_effort": "low", "daily_budget_usd": 0.5,
        }))
        config.chmod(0o600)
        env["EVA_COMPANION_FIXTURE_TRANSPORT"] = "1"
    for name in ("XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "HOME"):
        directory = root / name
        directory.mkdir(mode=0o700)
        env[name] = str(directory)
    if args.saved_eva or args.without_eva:
        settings = Path(env["XDG_CONFIG_HOME"]) / "aether/workbench.json"
        settings.parent.mkdir(mode=0o700)
        settings.write_text(json.dumps({"shared_eva": args.saved_eva, "organism": {"enabled": not args.without_eva}}))
        settings.chmod(0o600)
    performance = bool(args.key_to_pixel or args.idle_sample)
    env["AT_SPI_BUS_ADDRESS"] = os.environ["AT_SPI_BUS_ADDRESS"] = fixtures["private_accessibility_address"]()
    if args.peer_forge or compact_peer:
        config = Path(env["XDG_CONFIG_HOME"]) / "forge"
        config.mkdir(mode=0o700)
        (config / "config.toml").write_text('shell = "/bin/sh"\njsh_update_check = "never"\neva_companion_enabled = true\n')

    with contextlib.ExitStack() as cleanup:
        runtime_parent = pixel_timing.runtime_parent if pixel_timing else "/tmp"
        runtime = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="aether-x11-eva-", dir=runtime_parent)))
        cleanup.callback(stop_private_workspace, root, binary)
        eva_socket = runtime / "eva.sock"
        env.update(XDG_RUNTIME_DIR=str(runtime), EVA_COMPANION_SOCKET=str(eva_socket))
        if performance:
            prepare_performance_wm(jwm, root, env)

        def spawn(name, *command, environment=None):
            with (root / (name + ".log")).open("wb") as log:
                child = subprocess.Popen(command, cwd=root, env=environment if environment is not None else env,
                                         stdout=log, stderr=subprocess.STDOUT,
                                         start_new_session=True)
            cleanup.callback(fixtures["stop_driver"], child)
            return child

        def command(*argv):
            return subprocess.check_output(argv, cwd=root, env=env, text=True, timeout=5).strip()

        if args.gtk_ime:
            env["GTK_IM_MODULE"] = "gtk-im-context-simple"

        if args.work_card_handoff_verify:
            verification = runpy.run_path(str(Path(__file__).with_name("eva-handoff-verification.py")))
            workspace_host = getattr(args, "workspace_host", None) or binary
            workspace_host = workspace_host.resolve(strict=True)
            native_fixture = verification["prepare"](root, env, launch, workspace_host, fixtures, cleanup, spawn)
        if external_badge:
            state = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="aether-attention-")))
            env["JTERM_WORKSPACE_STATE_DIR"] = str(state)
            endpoint = state / "run" / "host.sock"
            spawn("external-workspace", binary, "--jterm-session-host")
            wait_for(endpoint.is_socket, "the private Workspace host did not listen")

        if pixel_timing:
            pixel_timing.prepare(root, env, runtime, profile, spawn, wait_for)
        simulated = env.get("EVA_COMPANION_FIXTURE_TRANSPORT") == "1"
        eva_process = spawn("eva", daemon, profile)
        if pixel_timing:
            pixel_timing.provider_started(eva_process, env)
        wait_for(eva_socket.is_socket, "the private Eva daemon did not listen")
        if simulated:
            # The daemon binds its socket before loading provider.json.
            wait_for(lambda: b"SIMULATED fixture transport" in (root / "eva.log").read_bytes(),
                     "The Eva fixture requires a debug jcompaniond with simulated transport", timeout=5)
        wm_process = spawn("jwm", jwm, "--backend", "x11rb")
        if pixel_timing:
            pixel_timing.window_manager_started(wm_process)
        ipc = runtime / "jwm-ipc.sock"
        wait_for(ipc.is_socket, "the private JWM did not listen")
        if not args.without_frame_feedback:
            wait_for(lambda: "_NET_WM_FRAME_TIMINGS" in command("xprop", "-root", "_NET_SUPPORTED"),
                     "JWM did not advertise extended frame timing")
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        spawn("webdriver", "WebKitWebDriver", "--host=127.0.0.1", f"--port={port}")
        driver = fixtures["Driver"](port)

        def ready():
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        wait_for(ready, "loopback WebKitWebDriver did not listen")
        driver.open(binary)
        cleanup.callback(driver.close)
        wait_for(lambda: fixtures["opened_page"](driver), "embedded Aether page did not load")

        def active_window(process):
            focused = command("xdotool", "getactivewindow")
            assert int(command("xdotool", "getwindowpid", focused)) == process, "Aether must own the focused window"
            return focused

        def jwm_command(name):
            with socket.socket(socket.AF_UNIX) as peer:
                peer.settimeout(5)
                peer.connect(str(ipc))
                peer.sendall((json.dumps({"command": name, "args": {}}) + "\n").encode())
                with peer.makefile("rb") as reply:
                    response = json.loads(reply.readline())
                    if not response["success"]:
                        raise RuntimeError(f"JWM declined {name}")
                    return response.get("data")

        def close_window(process):
            active_window(process)
            jwm_command("kill_client")

        def presented(prefix, previous):
            state = json.loads((profile / "residence.json").read_text())
            body = state["possible_body"]
            if (state["phase"] == "active" and body and body["host_id"].startswith(prefix)
                    and previous in state["retired_tokens"]):
                assert body["companion_id"] == previous["companion_id"]
                return body
            return None

        def open_forge(binary, previous):
            spawn("forge", binary.resolve(strict=True), "--no-restore", "--mode", "block")
            return wait_for(lambda: presented("forge-", previous),
                            "Forge did not receive Eva after Aether retired")

        def handoff(process, initial):
            aether_window = active_window(process)
            forge_token = open_forge(args.peer_forge, initial)
            command("xdotool", "windowactivate", "--sync", aether_window)
            token = wait_for(lambda: presented("aether-", forge_token), "Aether did not receive Eva after Forge retired")
            assert token["host_id"] == initial["host_id"] and token != initial
            return token

        def compact_test(process, initial, native_entry_visible):
            window = active_window(process)
            jwm_command("toggle_floating")

            def resize(width):
                driver.command("POST", "/window/rect", {"width": width, "height": 720})
                wait_for(lambda: f"WIDTH={width}" in command(
                    "xdotool", "getwindowgeometry", "--shell", window).splitlines(),
                    "the native Aether window did not reach the requested width")

            def journal():
                return json.loads((profile / "residence.json").read_text())

            resize(360)
            try:
                wait_for(lambda: not native_entry_visible(),
                         "the Eva body was still visible at 360 pixels")
            finally:
                state = journal()
                state["native_body_visible"] = native_entry_visible()
                (root / "compact-residence.json").write_text(json.dumps(state, indent=2) + "\n")
                command("import", "-window", "root", str(root / "compact-body.png"))
            assert state["phase"] == "active" and state["possible_body"] == initial
            assert initial not in state["retired_tokens"]
            driver.click("#eva-open")
            wait_for(lambda: driver.execute("return !document.querySelector('#eva-message').disabled"),
                     "the compact native window lost its work-card entry")
            driver.type("#eva-message", "Unsent compact draft")
            command("import", "-window", "root", str(root / "compact-card.png"))
            driver.type("#eva-message", "\ue00c")
            forge_token = None
            if compact_peer:
                forge_token = open_forge(compact_peer, initial)
                wait_for(lambda: not native_entry_visible(), "the body stayed visible after retirement")
                (root / "compact-handoff-residence.json").write_text(json.dumps(journal(), indent=2) + "\n")
                command("import", "-window", "root", str(root / "compact-handoff.png"))
                command("xdotool", "windowactivate", "--sync", window)
                deadline = time.monotonic() + 1.5
                while time.monotonic() < deadline:
                    state = journal()
                    assert state["phase"] == "active" and state["possible_body"] == forge_token
                    assert forge_token not in state["retired_tokens"] and not native_entry_visible()
                    time.sleep(.04)
            resize(880)

            def restored():
                state = journal()
                token = state["possible_body"]
                if state["phase"] == "active" and native_entry_visible() and token:
                    if forge_token:
                        if token == forge_token:
                            return None
                        assert token["host_id"] == initial["host_id"] and token["epoch"] > forge_token["epoch"]
                        assert token["companion_id"] == initial["companion_id"]
                        assert forge_token in state["retired_tokens"]
                    else:
                        assert token == initial
                    return token
                return None

            token = wait_for(restored, "the same body did not return after the native window expanded")
            driver.click("#eva-open")
            assert wait_for(lambda: driver.execute("return document.querySelector('#eva-message').value"),
                            "the compact draft did not return") == "Unsent compact draft"
            driver.type("#eva-message", "\ue00c")
            command("import", "-window", "root", str(root / "restored-body.png"))
            return token

        binary_sha = hashlib.sha256(binary.read_bytes()).hexdigest()
        if pixel_timing:
            result = pixel_timing.measure(driver, fixtures, command, jwm_command, profile)
        elif args.key_to_pixel:
            result = exercise_input_latency(driver, fixtures, command, jwm_command, spawn, profile, root,
                                            witness, probe, args.input_samples, binary_sha, not args.without_eva,
                                            args.input_stage_timing)
        elif args.idle_sample:
            driver.click("#open-integrated")
            wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the integrated shell did not activate")
            if not args.without_eva:
                wait_for(lambda: json.loads((profile / "residence.json").read_text())["phase"] == "active",
                         "idle sample requires a real presented Eva body")
            else:
                assert driver.execute("return document.querySelector('#eva-open').hidden")
                assert json.loads((profile / "residence.json").read_text())["possible_body"] is None
            process = int(command("xdotool", "getwindowpid", command("xdotool", "getactivewindow")))
            time.sleep(5)
            result = {"result": "passed", "eva_enabled": not args.without_eva,
                      **measure_idle(process, args.idle_sample, root / "idle-started.json", binary, binary_sha)}
        elif native_animation:
            animation = runpy.run_path(str(Path(__file__).with_name("eva-native-animation.py")))
            result = animation["measure"](driver, fixtures, command, jwm_command, root, eva_socket,
                                          binary, args.companion_tests, args.animation_dwell)
        elif args.work_card_handoff_verify:
            record = exercise_work_card_handoff(driver, fixtures, profile, native_fixture[0], command,
                                                recipe=native_fixture[3])
            def gui_pid():
                return int(command("xdotool", "getwindowpid", command("xdotool", "getactivewindow")))

            def restart_gui():
                previous = gui_pid()
                assert Path(f"/proc/{previous}/exe").resolve(strict=True) == binary
                descriptor = os.pidfd_open(previous)
                try:
                    retired = select.poll()
                    retired.register(descriptor, select.POLLIN)
                    driver.close()
                    assert retired.poll(10000), "Closing WebDriver did not retire the old native process"
                finally:
                    os.close(descriptor)
                driver.open(binary)
                current = gui_pid()
                assert current != previous and Path(f"/proc/{current}/exe").resolve(strict=True) == binary
                return {"previous_gui_pid": previous, "restarted_gui_pid": current}

            restart = restart_gui if getattr(args, "restart_before_launch", False) else None
            result = {"result": "passed", "provider": "fixture", **verification["exercise"](
                driver, wait_for, root, profile, record, native_fixture, restart_gui=restart),
                "workspace_sha256": hashlib.sha256(workspace_host.read_bytes()).hexdigest()}
        elif args.work_card_handoff or args.work_card_project:
            result = exercise_work_card_handoff(driver, fixtures, profile, root / "repository", command,
                                                project=args.work_card_project)
        elif args.work_card_pending_badge:
            result = exercise_closed_workspace_badge(driver, fixtures, root / "repository", command)
        elif external_badge:
            result = exercise_external_workspace_badge(driver, fixtures, root, command, endpoint)
        elif args.work_card_code:
            def clipboard():
                result = subprocess.run(["xclip", "-selection", "clipboard", "-o"], env=env,
                                        timeout=3, capture_output=True, text=True)
                return result.stdout if result.returncode == 0 else None

            result = exercise_reply_code(driver, fixtures, profile, clipboard)
        elif args.work_card:
            def resize_window(width):
                if width == 360:
                    jwm_command("toggle_floating")
                driver.command("POST", "/window/rect", {"width": width, "height": 720})

            keyboard = lambda *keys: command("xdotool", *keys)
            result = exercise_work_card(driver, fixtures, resize_window, keyboard if args.gtk_ime else None,
                                        proactivity=args.proactivity,
                                        layout_keyboard=keyboard if args.work_card_layout else None)
            if getattr(args, "work_card_failed_command", False):
                exercise_failed_command_review(driver, fixtures)
                result["failed_command_review_without_send"] = True
        elif args.without_frame_feedback:
            assert "_NET_WM_FRAME_TIMINGS" not in command("xprop", "-root", "_NET_SUPPORTED")
            driver.click("#open-integrated")
            wait_for(lambda: driver.execute(fixtures["READ"])["writable"], "the jsh shell did not activate")
            marker = root / "exit-marker"
            driver.type("#ime-input", f"touch {shlex.quote(str(marker))}\ue007")
            wait_for(marker.is_file, "the command did not reach the real PTY")
            until = time.monotonic() + 2
            while time.monotonic() < until:
                residence = json.loads((profile / "residence.json").read_text())
                assert residence["phase"] == "unplaced" and residence["possible_body"] is None
                time.sleep(.08)
            result = {"result": "passed", "admission_blocked_without_presentation": True}
        else:
            result = companion(driver, fixtures, profile, close_window, handoff if args.peer_forge else None,
                               compact_test=compact_test if compact_body else None)
            result["presentation_protocol"] = "_NET_WM_FRAME_TIMINGS"
            if args.peer_forge:
                result.update(aether_forge_round_trip=True,
                              forge_sha256=hashlib.sha256(args.peer_forge.read_bytes()).hexdigest())
            if compact_body:
                result.update(compact_entry_at_360=True, draft_preserved=True)
                if compact_peer:
                    result.update(compact_forge_round_trip=True,
                                  forge_sha256=hashlib.sha256(compact_peer.read_bytes()).hexdigest())
                else:
                    result["same_token_restored_at_880"] = True
        result.update(backend="x11", compositor="jwm", gdk_scale=args.gdk_scale, binary_sha256=binary_sha, **{
            name + "_sha256": hashlib.sha256(path.read_bytes()).hexdigest()
            for name, path in (("daemon", daemon), ("jwm", jwm), ("jsh", jsh))
        })
        if performance:
            result.update(software_renderer="llvmpipe", compositor_api="glx", private_desktop_bar=False)
        (root / "result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result), flush=True)
        if native_animation:
            animation["write_case_reports"](root, result)
            if result["result"] != "passed":
                raise RuntimeError("Static or Hidden submitted additional native animation frames")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    for name in ("daemon", "jwm", "jsh", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    variant = parser.add_mutually_exclusive_group()
    variant.add_argument("--without-frame-feedback", action="store_true")
    variant.add_argument("--peer-forge", type=Path)
    variant.add_argument("--work-card", action="store_true")
    variant.add_argument("--work-card-handoff", action="store_true")
    variant.add_argument("--work-card-handoff-verify", action="store_true",
                         help="explicitly launch, verify and accept the same Eva task using local fixtures")
    parser.add_argument("--restart-before-launch", action="store_true",
                        help="reopen the saved task in a fresh GUI before authorizing launch")
    parser.add_argument("--workspace-host", type=Path,
                        help="use a separately built exact Workspace host binary")
    variant.add_argument("--work-card-project", action="store_true")
    variant.add_argument("--work-card-pending-badge", action="store_true")
    variant.add_argument("--work-card-external-badge", action="store_true",
                         help="verify the closed Eva badge after an independent genuine Workspace save")
    variant.add_argument("--work-card-code", action="store_true", help="verify display-only fenced code and its native copy")
    variant.add_argument("--compact-body", action="store_true",
                         help="verify hidden body and draft retention through the 360px compact layout")
    parser.add_argument("--compact-peer-forge", type=Path,
                        help="also hand off the narrow Aether body to Forge and return it after widening")
    variant.add_argument("--idle-sample", type=int, metavar="SECONDS")
    variant.add_argument("--key-to-pixel", type=Path, metavar="PROBE", help="use the shared 120 × 40 X11 input witness")
    variant.add_argument("--native-animation", action="store_true",
                         help="measure native animation submissions in Static and Hidden")
    parser.add_argument("--animation-dwell", type=float, default=2, metavar="SECONDS")
    parser.add_argument("--companion-tests", type=Path,
                        default=Path(__file__).resolve().parents[2] / "jcompanion/tests")
    parser.add_argument("--input-samples", type=int, default=100)
    parser.add_argument("--input-stage-timing", action="store_true",
                        help="also time terminal dispatch, PTY output, and visible pixels")
    parser.add_argument("--without-eva", action="store_true", help="disable Eva for the paired performance sample")
    parser.add_argument("--saved-eva", action="store_true", help="enable Shared Eva from private settings without launcher overrides")
    parser.add_argument("--gdk-scale", type=int, choices=(1, 2), default=1)
    parser.add_argument("--gtk-ime", action="store_true", help="exercise the composer with GTK's native Unicode input method")
    parser.add_argument("--proactivity", action="store_true", help="verify suggestion pauses preserve the requested local task receipt")
    parser.add_argument("--work-card-layout", action="store_true", help="verify native measured docking, keyboard, and scroll retention")
    parser.add_argument("--work-card-failed-command", action="store_true",
                        help="with --work-card, verify a failed PTY command is reviewed without sending it")
    args = parser.parse_args()
    if (args.restart_before_launch or args.workspace_host) and not args.work_card_handoff_verify:
        parser.error("--restart-before-launch and --workspace-host require --work-card-handoff-verify")
    if args.saved_eva and args.without_eva:
        parser.error("--saved-eva conflicts with --without-eva")
    if args.without_eva and args.idle_sample is None and not args.key_to_pixel:
        parser.error("--without-eva requires --idle-sample or --key-to-pixel")
    if args.input_stage_timing and not args.key_to_pixel:
        parser.error("--input-stage-timing requires --key-to-pixel")
    if args.compact_peer_forge and not args.compact_body:
        parser.error("--compact-peer-forge requires --compact-body")
    if not 1 <= args.input_samples <= 10000:
        parser.error("--input-samples must be between 1 and 10000")
    if args.native_animation and (args.gdk_scale != 1 or not 1 <= args.animation_dwell <= 5):
        parser.error("native animation needs scale 1 and a dwell of 1 to 5 seconds")
    if args.native_animation and os.environ.get("XDG_SESSION_ID") != "aether-x11-qa":
        parser.error("launch the native animation probe with XDG_SESSION_ID=aether-x11-qa")
    if args.idle_sample is not None and not 1 <= args.idle_sample <= 900:
        parser.error("--idle-sample must be between 1 and 900 seconds")
    if args.gtk_ime and not args.work_card:
        parser.error("--gtk-ime requires --work-card")
    if args.proactivity and not args.work_card:
        parser.error("--proactivity requires --work-card")
    if args.work_card_layout and not args.work_card:
        parser.error("--work-card-layout requires --work-card")
    run(args)
