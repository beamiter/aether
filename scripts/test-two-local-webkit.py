#!/usr/bin/env python3
"""Drive the exact Aether desktop binary and two owned local PTYs in WebKitGTK."""
import argparse
import contextlib
import errno
import fcntl
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import pty
from pathlib import Path
import re
import shlex
import shutil
import signal
import socket
import sqlite3
import struct
import subprocess
import tempfile
import termios
import threading
import time
from urllib.parse import quote

ELEMENT = "element-6066-11e4-a52e-4f735466cecf"
READ = """
const canvas = document.querySelector('main canvas');
const ctx = canvas.getContext('2d');
const peer = document.querySelector('#peer-canvas');
const peerScale = peer.width / (parseFloat(peer.style.width) || peer.width);
const history = document.querySelector('#history-output');
const scale = canvas.width / (parseFloat(canvas.style.width) || canvas.width);
return {
  status: document.querySelector('#status').textContent,
  health: document.querySelector('#health').textContent,
  transport: document.querySelector('#health').dataset.transport || '',
  cursor: document.querySelector('#cursor-status').textContent,
  draft: document.querySelector('#input').value,
  writable: !document.querySelector('#input').disabled &&
            !document.querySelector('#send').disabled,
  resize: !document.querySelector('#resize').disabled,
  chooser: !document.querySelector('#local-shell-options').hidden,
  options: Array.from(document.querySelector('#local-shell-selection').options,
                       option => option.value),
  selected: document.querySelector('#local-shell-selection').value,
  choose: !document.querySelector('#attach-selected-local').disabled,
  second: !document.querySelector('#open-second-local').disabled,
  tabs: Array.from(document.querySelectorAll('#local-tab-list button'), tab => tab.dataset.epoch),
  available_tabs: Array.from(document.querySelectorAll('#local-tab-list button:enabled'), tab => tab.dataset.epoch),
  current_tab: document.querySelector('#local-tab-list [aria-current]')?.dataset.epoch || null,
  split: document.querySelector('#terminal-panes').dataset.split || '',
  split_enabled: document.querySelector('#split-local')?.disabled === false,
  peer_geometry: peer.dataset.geometry || '',
  peer_pixel: Array.from(peer.getContext('2d').getImageData(2,2,1,1).data),
  peer_fifth_row_pixel: Array.from(peer.getContext('2d').getImageData(2,Math.floor(96 * peerScale) + 2,1,1).data),
  active_x: document.querySelector('#active-pane').getBoundingClientRect().left,
  peer_x: document.querySelector('#peer-pane').getBoundingClientRect().left,
  focused: document.activeElement?.id,
  // The earlier two-tab binary hides the enclosing panel, newer builds
  // hide the button itself. A hidden ancestor cannot offer a restore.
  restore_layout: !document.querySelector('#restore-local-layout').closest('[hidden]') &&
                  !document.querySelector('#restore-local-layout').disabled,
  dump: history.value,
  find_status: document.querySelector('#history-find-status').textContent,
  selected_history: history.value.slice(history.selectionStart, history.selectionEnd),
  selection_context: history.value.slice(Math.max(0, history.selectionStart - 6), history.selectionStart),
  pixel: Array.from(ctx.getImageData(2, 2, 1, 1).data),
  fifth_row_pixel: Array.from(ctx.getImageData(2, Math.floor(96 * scale) + 2, 1, 1).data)
};
"""


class ProtocolError(RuntimeError):
    def __init__(self, command, error):
        super().__init__(f"{command}: {error}")
        self.error = error


class Driver:
    def __init__(self, port):
        self.port = port
        self.session = None

    def request(self, method, path, data=None, timeout=7):
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)) as connection:
            body = None if data is None else json.dumps(data)
            headers = {} if body is None else {"Content-Type": "application/json"}
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            message = json.loads(response.read(131072))
            value = message["value"]
            if response.status != 200:
                code = value.get("error", "unknown error") if isinstance(value, dict) else "unknown error"
                raise ProtocolError(f"{method} {path}", code)
            return value

    def open(self, binary, *, fit=False, automatic=False, arguments=()):
        options = {"binary": str(binary)}
        if arguments:
            options["args"] = list(arguments)
        result = self.request("POST", "/session", {
            "capabilities": {
                "alwaysMatch": {"webkitgtk:browserOptions": options},
                "firstMatch": [{}],
            },
        }, timeout=25)
        session = result["sessionId"]
        if not isinstance(session, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", session):
            raise ValueError("unusable WebKit WebDriver session identifier")
        self.session = session
        if automatic:
            wait_for(lambda: self.execute("""
                return document.readyState === 'complete' &&
                    document.querySelector('#active-pane')?.dataset.chatSurface === 'prompt';
            """), "the automatic shell did not reach its first prompt")
            return
        wait_for(lambda: opened_page(self), "embedded Aether tauri: page did not load")
        if not fit and self.execute("return document.querySelector('#fit-size')?.checked ?? false"):
            self.click("#fit-size")
            if self.execute("return document.querySelector('#session-tools')?.open"):
                self.type("#show-session-tools", "\ue007")

    def command(self, method, path, data=None):
        assert self.session is not None
        # Send Keys replies only after dispatching the entire sequence. A
        # long PTY line can take over seven seconds on a busy software
        # renderer. Allow time per character, never replay a timed-out line.
        timeout = 7
        if method == "POST" and path.endswith("/value") and data:
            timeout = min(30, max(timeout, len(data.get("text", "")) / 10))
        return self.request(method, f"/session/{self.session}{path}", data, timeout=timeout)

    def execute(self, read_only_script, args=()):
        return self.command("POST", "/execute/sync", {"script": read_only_script, "args": list(args)})

    def find_element_path(self, selector):
        item = self.command("POST", "/element", {"using": "css selector", "value": selector})[ELEMENT]
        return "/element/" + quote(item, safe="")

    def element_path(self, selector):
        panels = self.execute(f"""
            const panels = [];
            let node = document.querySelector({json.dumps(selector)});
            while (node) {{
                // A narrow window with the inspector open uses a sidebar drawer.
                if (node.matches('#terminal-sidebar[hidden]')) panels.unshift(node.id);
                const parent = node.parentElement;
                if (parent?.matches('details[data-panel]:not([open])') &&
                    node !== parent.querySelector(':scope > summary')) panels.unshift(parent.id);
                // The search view keeps the disclosure open but hides the
                // normal toolbar. Switch back using the same button a user
                // would press before interacting with the bookmark filter.
                if (parent?.matches('#terminal-chat-transcript #command-block-tools[open][data-search]') &&
                    node.matches('.command-block-controls')) panels.unshift(parent.id);
                node = parent;
            }}
            return panels;
        """)
        # Top-level panels open from persistent chrome. Nested sections still
        # use their own summaries and keep their original disclosure state.
        triggers = {"terminal-sidebar": "#terminal-sidebar-toggle",
                    "session-tools": "#show-session-tools",
                    "terminal-tools": "#show-workspace-tools",
                    "terminal-history": "#show-history"}
        for panel in panels:
            if panel == "command-block-tools" and self.execute(
                    "return !!document.querySelector('#terminal-chat-transcript #block-bar')"):
                self.click("#block-find" if selector == "#command-block-query" else "#block-options")
                continue
            self.click(triggers.get(panel, f"#{panel} > summary"))
        # WebKit considers a partially visible control in view even if the
        # click point falls outside its independently scrolling panel.
        self.execute("""
            const target = document.querySelector(arguments[0]);
            // WebDriver clicks an option through its owning select. The row
            // may be visible even when the select's center is clipped.
            const node = target?.closest('select') ?? target;
            const panel = node?.closest('#terminal-tools .panel-content, #session-tools .panel-content, #command-block-home');
            if (!panel) return;
            const r = node.getBoundingClientRect();
            for (const host of [panel,node.closest('#vim9-project'),node.closest('#vproject-choices')]) {
                if (!host) continue;
                const box = host.getBoundingClientRect();
                if (r.height && (r.top < box.top || r.bottom > box.bottom)) {
                    node.scrollIntoView({block:'nearest', inline:'nearest'});
                    break;
                }
            }
        """, [selector])
        return self.find_element_path(selector)

    def click_hit_receipt(self, selector, phase):
        """Sample the WebDriver in-view center without reading page content."""
        try:
            receipt = self.execute("""
                const target = document.querySelector(arguments[0]);
                const rect = target?.getClientRects()[0];
                if (!rect) return {present: !!target, rect: null};
                const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
                const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
                const point = left < right && top < bottom ?
                    [Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)] : null;
                const hit = point && document.elementFromPoint(...point);
                const hitRole = !hit ? null : target.contains(hit) ? 'target' :
                    hit.closest('#app-header') ? 'app-header' :
                    hit.closest('.terminal-toolbar') ? 'terminal-toolbar' :
                    hit.closest('#terminal-panes') ? 'terminal-panes' :
                    hit.closest('#session-tools') ? 'session-tools' : 'other';
                return {present: true, rect: [rect.left, rect.top, rect.width, rect.height].map(Math.round),
                        point, hit: hitRole, viewport: [innerWidth, innerHeight],
                        disabled: target.disabled === true, bodyScroll: Math.round(document.body.scrollTop)};
            """, [selector])
        except (OSError, ProtocolError):
            receipt = None
        print(json.dumps({"case": "AETHER.THREE_PANES.CLICK_INTERCEPTED",
                          "control": selector, "phase": phase, "receipt": receipt}), flush=True)

    def click(self, selector, *, trace_hit=False):
        path = self.element_path(selector)
        try:
            self.command("POST", path + "/click", {})
        except ProtocolError as error:
            if error.error == "element not interactable":
                # A shell focus transition can retire a disclosure, and
                # WebKit can leave its control clipped at the viewport edge.
                # Reopen through the summary and center the same control
                # before one fresh WebDriver click.
                self.click_hit_receipt(selector, "not-interactable")
                path = self.element_path(selector)
                self.execute("document.querySelector(arguments[0]).scrollIntoView({block:'center', inline:'nearest'});", [selector])
                self.command("POST", path + "/click", {})
                return
            if error.error != "element click intercepted":
                raise
            if trace_hit:
                self.click_hit_receipt(selector, "initial")
            # A prior panel can leave a toolbar control under the sticky header.
            self.execute(f"document.querySelector({json.dumps(selector)}).scrollIntoView({{block:'center'}});")
            try:
                self.command("POST", path + "/click", {})
            except ProtocolError as retry:
                if trace_hit and retry.error == "element click intercepted":
                    self.click_hit_receipt(selector, "centered-retry")
                raise

    def type(self, selector, text):
        self.command("POST", self.element_path(selector) + "/value", {"text": text})

    def keys(self, *chord):
        events = [{"type": "keyDown", "value": key} for key in chord]
        events.extend({"type": "keyUp", "value": key} for key in reversed(chord))
        self.command("POST", "/actions", {"actions": [{"type": "key", "id": "shell-shortcuts", "actions": events}]})

    def clear(self, selector):
        self.command("POST", self.element_path(selector) + "/clear", {})

    def close_terminal(self, *, keyboard=False, timeout=10):
        """Close this fixture's selected terminal, approving its own review only.

        Older binaries have no review dialog. Keep their original Close path,
        and leave existing callers responsible for PID/status assertions.
        """
        read = """
          const review=document.querySelector('#terminal-close-review');
          const remote=document.querySelector('#ssh-view-tab-list [aria-current]');
          const local=document.querySelector('#local-tab-list [aria-current]');
          return {review:!!review?.open, target:remote?.dataset.sshView ?? local?.dataset.epoch ?? null,
            disabled:document.querySelector('#close').disabled,
            status:document.querySelector('#status').textContent,
            focused:document.activeElement?.id,
            confirm:!!review?.querySelector('#terminal-close-confirm')};
        """
        before = self.execute(read)
        if before['review']:
            raise AssertionError('A prior close review is already open; fixture cleanup cannot approve it')
        if keyboard:
            self.type('#close', '\ue007')
        else:
            self.click('#close')
        stop_at = time.monotonic() + timeout
        while time.monotonic() < stop_at:
            state = self.execute(read)
            if state['review']:
                if state['target'] != before['target'] or not state['confirm']:
                    raise AssertionError('Fixture close review changed its selected terminal')
                if state['focused'] != 'terminal-close-cancel':
                    raise AssertionError('Fixture close review did not default to Cancel')
                self.type('#terminal-close-confirm', '\ue007')
                wait_for(lambda: not self.execute(read)['review'], 'fixture close review did not retire', timeout=timeout)
                return
            if state['disabled'] or state['status'].startswith('Terminal closed') or state['target'] != before['target']:
                return
            if state['status'].startswith('Close error:'):
                raise AssertionError(state['status'])
            time.sleep(.02)
        raise AssertionError('Fixture Close neither completed nor presented its running-work review')

    def close(self):
        if self.session is not None:
            self.command("DELETE", "")
            self.session = None

    def close_after_native_window_closed(self, window_closed):
        """Retire protocol bookkeeping only after independently verified native close.

        The owning ExitStack still terminates and reaps its private driver group.
        Explicit close/restart calls retain the strict close() path.
        """
        if not window_closed():
            raise AssertionError("Native window closure was not verified")
        try:
            self.close()
        except (TimeoutError, ConnectionError, http.client.RemoteDisconnected) as error:
            if not window_closed():
                raise
            self.session = None
            return {"native_window_closed": True,
                    "delete_session_transport_error": type(error).__name__}
        return {"native_window_closed": True}


def wait_for(predicate, label, timeout=10):
    stop_at = time.monotonic() + timeout
    while time.monotonic() < stop_at:
        if value := predicate():
            return value
        time.sleep(.08)
    raise AssertionError(label)


def opened_page(driver):
    return driver.execute("""
        const open = document.querySelector('#open');
        return document.readyState === 'complete'
            && location.protocol === 'tauri:' && location.hostname === 'localhost'
            && Boolean(globalThis.__TAURI__?.core?.invoke) && Boolean(open && !open.disabled);
    """)


def shell_identity(sidecar):
    pid = int(sidecar.read_text())
    if pid <= 1:
        raise ValueError("bad owned shell PID")
    return pid, birth(pid)


def birth(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()[19]
    except (FileNotFoundError, ProcessLookupError):
        return None


def write_from_current_tab(driver, pid_file, color=None):
    command = f"printf '%s' \"$$\" > {shlex.quote(str(pid_file))}"
    if color:
        r, g, b, _ = color
        command = (f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{r};{g};{b}m%20s\\033[0m\\r\\n' ''; "
                   + command)
    driver.clear("#input")
    driver.type("#input", command)
    driver.click("#send")
    wait_for(lambda: pid_file.is_file() and pid_file.stat().st_size > 0, "writable tab did not accept input")
    return shell_identity(pid_file)


TAB_EVIDENCE_START = """
window.__aetherTabEvidence?.();
const epoch = arguments[0];
const events = [];
let clipped = false;
const safeEpoch = value => /^[1-9][0-9]{0,9}$/.test(value ?? '') ? value : null;
function snapshot() {
  const list = document.querySelector('#local-tab-list');
  const target = list?.querySelector(`button[data-epoch="${epoch}"]`);
  const focus = document.activeElement;
  const rect = target?.getBoundingClientRect();
  const status = document.querySelector('#status')?.textContent ?? '';
  return {
    active: safeEpoch(list?.querySelector('button[aria-current]')?.dataset.epoch),
    target_present: !!target, target_disabled: target?.disabled ?? null,
    target_rect: rect ? [rect.left, rect.top, rect.width, rect.height].map(Math.round) : null,
    viewport: [innerWidth, innerHeight],
    writable: document.querySelector('#input')?.disabled === false,
    focus: target && focus === target ? 'target' : list?.contains(focus) ? 'other-tab'
      : focus?.id === 'ime-input' ? 'terminal-input' : focus === document.body ? 'body' : 'other',
    status: status === 'Wait for the current input request to finish before switching shells.' ||
      status === 'Wait for the current shell input before switching tabs.' ? 'pending-input'
      : /^Local shell [0-9]+ active[.]$/.test(status) ? 'local-active' : status ? 'other' : 'empty',
  };
}
const initial = snapshot();
function record(event) {
  if (event.type !== 'click' && event.key !== 'Enter') return;
  if (events.length === 12) { clipped = true; return; }
  const hit = event.target?.closest?.('#local-tab-list button[data-epoch]');
  events.push({type: event.type, trusted: event.isTrusted, hit_epoch: safeEpoch(hit?.dataset.epoch),
               point: event.type === 'click' ? [Math.round(event.clientX), Math.round(event.clientY)] : null});
}
const kinds = ['click', 'keydown', 'keyup'];
for (const kind of kinds) document.addEventListener(kind, record, true);
window.__aetherTabEvidence = (stop = true) => {
  if (stop) for (const kind of kinds) document.removeEventListener(kind, record, true);
  return {initial, final: snapshot(), events, clipped};
};
"""

TAB_EVIDENCE_STOP = """
const finish = window.__aetherTabEvidence;
delete window.__aetherTabEvidence;
if (finish) finish();
"""
TAB_EVIDENCE_READ = TAB_EVIDENCE_STOP.replace("if (finish) finish();", "return finish?.() ?? null;")
TAB_EVIDENCE_PEEK = "return window.__aetherTabEvidence?.(false) ?? null;"


def optional_tab_evidence(driver, script, args=()):
    with contextlib.suppress(Exception):
        if driver.session is not None:
            return driver.request("POST", f"/session/{driver.session}/execute/sync",
                                  {"script": script, "args": list(args)}, timeout=1)
    return None


def tab_pointer_missed(evidence, number):
    if not isinstance(evidence, dict) or evidence.get("clipped") is not False:
        return False
    clicks = [event for event in evidence.get("events", []) if event.get("type") == "click"]
    return (any(event.get("trusted") is True for event in clicks)
            and all(event.get("hit_epoch") != number for event in clicks))


def tab_enter_delivered(evidence, number):
    return (isinstance(evidence, dict) and evidence.get("clipped") is False
            and any(event.get("type") == "keydown" and event.get("trusted") is True
                    and event.get("hit_epoch") == number for event in evidence.get("events", [])))


def click_tab(driver, number, *, three_pane=False, phase=None):
    assert re.fullmatch(r"[1-9][0-9]{0,9}", number)
    if phase is None and not three_pane:
        return _click_tab(driver, number, three_pane=three_pane)

    attempts = []
    optional_tab_evidence(driver, TAB_EVIDENCE_START, (number,))

    def note(gesture, outcome):
        if len(attempts) < 12:
            attempts.append({"gesture": gesture, "outcome": outcome})

    try:
        return _click_tab(driver, number, three_pane=three_pane, note=note,
                          pointer_evidence=lambda: optional_tab_evidence(driver, TAB_EVIDENCE_PEEK))
    except Exception:
        evidence = optional_tab_evidence(driver, TAB_EVIDENCE_READ)
        with contextlib.suppress(Exception):
            print(json.dumps({"case": "AETHER.THREE_PANES.TAB_ACTIVATION_FAILURE",
                              "phase": phase, "target": number, "requests": attempts,
                              "dom": evidence}), flush=True)
        raise
    finally:
        # Also clean up after a timed-out diagnostic RPC or successful switch.
        optional_tab_evidence(driver, TAB_EVIDENCE_STOP)


def _click_tab(driver, number, *, three_pane, note=lambda *_: None, pointer_evidence=lambda: None):
    selector = f'#local-tab-list [data-epoch="{number}"]'
    # A single local pane has no separate Local panes disclosure. Its visible
    # workspace tab still identifies that exact shell, even after closing SSH.
    group = f'#workspace-group-tab-list button[data-kind="local"][data-pane-key="{number}"]'
    if driver.execute("""
        return document.querySelectorAll('#local-tab-list [data-epoch]').length === 1 &&
               document.querySelectorAll(arguments[0]).length === 1;
    """, [group]):
        selector = group
    wait_messages = {
        "Wait for the current input request to finish before switching shells.",
        "Wait for the current shell input before switching tabs.",
    }
    last_click = None
    attempted_status = None
    used_keyboard = False
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        state = driver.execute(READ)
        if state["current_tab"] == number and state["writable"]:
            return
        retry_requested = state["status"] in wait_messages and time.monotonic() - (last_click or 0) >= .25
        if (number in state["available_tabs"] and state["current_tab"] != number
                and (last_click is None or retry_requested)):
            try:
                if three_pane:
                    # The previous shell write may have scrolled the Session
                    # panel below the stage. Reveal the full toolbar before
                    # letting WebDriver target the tab's center.
                    driver.execute("document.body.scrollTop = 0;")
                driver.click(selector, trace_hit=three_pane)
                last_click = time.monotonic()
                attempted_status = state["status"]
                note("click", "returned")
            except ProtocolError as error:
                note("click", "stale" if error.error == "stale element reference" else "webdriver_error")
                if error.error != "stale element reference":
                    raise
        elif (number in state["available_tabs"] and state["current_tab"] != number
              and not used_keyboard and last_click is not None
              and time.monotonic() - last_click >= .5):
            # The restored Wayland view can deliver WebDriver's pointer to a
            # different control. A captured target hit leaves handler failures
            # visible; only an observed miss permits this keyboard alternate.
            pointer = pointer_evidence() if three_pane else None
            alternate = tab_pointer_missed(pointer, number) if three_pane else state["status"] == attempted_status
            if alternate:
                try:
                    driver.type(selector, "\ue007")
                    used_keyboard = True
                    note("enter", "returned")
                    if three_pane:
                        keyboard = pointer_evidence()
                        assert tab_enter_delivered(keyboard, number), "trusted Enter did not reach the requested tab"
                        print(json.dumps({"case": "AETHER.THREE_PANES.TAB_KEYBOARD_AFTER_POINTER_MISS",
                                          "target": number, "pointer": pointer, "keyboard": keyboard}), flush=True)
                except ProtocolError as error:
                    note("enter", "stale" if error.error == "stale element reference" else "webdriver_error")
                    if error.error != "stale element reference":
                        raise
        time.sleep(.08)
    raise AssertionError(f"Shell {number} did not regain input: active={state['current_tab']}, "
                         f"writable={state['writable']}, status={state['status']!r}")


CLOSE_EVIDENCE_START = """
window.__aetherCloseEvidence?.();
delete window.__aetherCloseEvidence;
const close = document.querySelector('#close');
const detach = document.querySelector('#detach');
const status = document.querySelector('#status');
const events = [], transitions = [], phases = [];
let clipped = false;
function phase() {
  const text = status.textContent;
  if (text.startsWith('Terminal closed; direct child reaped.')) return 'closed_reaped';
  if (text.startsWith('Terminal closed; direct-child cleanup')) return 'closed_cleanup_pending';
  if (text.startsWith('Close error:')) return 'close_error';
  if (text.startsWith('Local shell ')) return 'local_shell';
  if (text.startsWith('Reconnected to the existing shell')) return 'reattached';
  if (text.startsWith('Terminal output') || text.startsWith('Local output stream paused:')) return 'output_status';
  return text ? 'other' : 'empty';
}
function snapshot() {
  const focus = document.activeElement;
  return {phase:phase(), close_disabled:close.disabled, detach_disabled:detach.disabled,
    focus:focus===close?'close':focus===detach?'detach':focus===document.body?'body':'other',
    selected:!!document.querySelector('#local-tab-list [aria-current]')};
}
const initial = snapshot();
function append(list,value) {
  if (list.length < 16) list.push(value);
  else clipped = true;
}
function note(event) {
  const route = event.composedPath();
  append(events, {type:event.type, trusted:event.isTrusted, on_close:route.includes(close),
    on_detach:route.includes(detach), close_disabled:close.disabled, detach_disabled:detach.disabled});
}
const kinds = ['keydown', 'keyup', 'click'];
for (const kind of kinds) document.addEventListener(kind, note, true);
function observe(records) {
  // oldValue records every transition, even if a refusal re-enables both
  // controls before the observer callback runs. Keep only bounded evidence.
  const states = {close:close.disabled, detach:detach.disabled};
  const start = Math.max(0, records.length - 32), changes = [];
  if (start) clipped = true;
  for (let i = records.length - 1; i >= start; i--) {
    const record = records[i];
    if (record.type !== 'attributes') continue;
    const control = record.target === close ? 'close' : 'detach';
    const before = record.oldValue !== null;
    if (before !== states[control]) changes.push({control, before_disabled:before, after_disabled:states[control]});
    states[control] = before;
  }
  for (const value of changes.reverse()) append(transitions,value);
  const current = phase();
  if (current !== (phases.at(-1) ?? initial.phase)) append(phases,current);
}
const observer = new MutationObserver(observe);
observer.observe(status, {childList:true, characterData:true, subtree:true});
for (const button of [close,detach])
  observer.observe(button, {attributes:true, attributeFilter:['disabled'], attributeOldValue:true});
window.__aetherCloseEvidence = () => {
  observe(observer.takeRecords());
  for (const kind of kinds) document.removeEventListener(kind, note, true);
  observer.disconnect();
  return {initial, final:snapshot(), events, transitions, phases, clipped};
};
"""


CLOSE_EVIDENCE_STOP = """
const finish = window.__aetherCloseEvidence;
delete window.__aetherCloseEvidence;
if (finish) finish();
"""
CLOSE_EVIDENCE_READ = CLOSE_EVIDENCE_STOP.replace("if (finish) finish();", "return finish?.() ?? null;")


def optional_close_evidence(driver, script):
    # Collect diagnostics without changing the native activation or its wait.
    with contextlib.suppress(Exception):
        if driver.session is not None:
            return driver.request("POST", f"/session/{driver.session}/execute/sync",
                                  {"script":script, "args":[]}, timeout=1)
    return None


def known_owned_shell(identity):
    child, original_birth = identity
    if original_birth is not None:
        with contextlib.suppress(Exception):
            return birth(child) == original_birth
    return None


def close_without_stale_presentation(driver, state, selected, peer, reap_label):
    pid, expected_birth = selected
    before = {"selected":known_owned_shell(selected), "peer":known_owned_shell(peer)}
    initial = state()
    def visible_roster():
        return driver.execute("""
          const tabs=document.querySelector('#local-tabs');
          return tabs.hidden ? {tabs:[],current:null} : {
            tabs:Array.from(document.querySelectorAll('#local-tab-list button[data-epoch]'),tab=>tab.dataset.epoch),
            current:document.querySelector('#local-tab-list button[aria-current]')?.dataset.epoch ?? null};
        """)
    initial_roster = visible_roster()
    old_tab = initial_roster["current"]
    remaining = set(initial_roster["tabs"]) - {old_tab}
    wait_for(lambda: driver.execute("return !document.querySelector('#close').disabled;"),
             "Close did not become available")
    optional_close_evidence(driver, CLOSE_EVIDENCE_START)
    try:
        driver.close_terminal(keyboard=True)
        wait_for(lambda: birth(pid) != expected_birth, reap_label)
        if old_tab is not None:
            wait_for(lambda: old_tab not in visible_roster()["tabs"], "closed tab remains in the live roster")
        closed = state()
        if visible_roster()["current"] is not None:
            assert len(remaining) == 1 and visible_roster()["current"] in remaining, "Close selected a foreign tab"
            assert before["peer"] is True and known_owned_shell(peer) is True, "Close lost its original surviving peer"
            expected_pixel = initial["peer_pixel"]
            assert expected_pixel[3] != 0 and expected_pixel != initial["pixel"], "fixture lacks distinct retained peer pixels"
            wait_for(lambda: state()["writable"] and state()["pixel"] == expected_pixel,
                     "the surviving peer did not replace the closed terminal pixels")
            presentation = "original-peer-resumed"
        else:
            assert closed["pixel"] == [0, 0, 0, 0], "a closed shell left pixels in the WebKit canvas"
            assert closed["cursor"] == closed["health"] == closed["dump"] == "", "closed shell status or text remains visible"
            presentation = "closed-view-cleared"
        if before["peer"] is True:
            assert known_owned_shell(peer) is True, "Close reaped the retained peer"
        print(json.dumps({"case":"AETHER.CLOSE.STRUCTURAL", "selected_pid_reaped":True,
                          "closed_epoch_removed":old_tab is None or old_tab not in visible_roster()["tabs"],
                          "original_peer_retained":before["peer"] is not True or known_owned_shell(peer) is True,
                          "presentation":presentation}), flush=True)
    except Exception:
        after = {"selected":known_owned_shell(selected), "peer":known_owned_shell(peer)}
        gesture = optional_close_evidence(driver, CLOSE_EVIDENCE_READ)
        with contextlib.suppress(Exception):
            print("Native Close failure:", json.dumps({"known_owned_before":before,
                  "known_owned_after":after,"gesture":gesture}), flush=True)
        raise
    finally:
        optional_close_evidence(driver, CLOSE_EVIDENCE_STOP)


def drag_pane_divider(driver, selector, points, *, rows=False):
    # The balance sliders leave their menu over the divider in small windows.
    if driver.execute("return document.querySelector('#pane-menu').open;"):
        driver.click("#pane-menu > summary")
    x, y, span = driver.execute("""
      const r = document.querySelector(arguments[0]).getBoundingClientRect();
      const box = document.querySelector('#terminal-panes').getBoundingClientRect();
      return [Math.round(r.left + r.width/2), Math.round(r.top + r.height/2), box[arguments[1]] - 6];
    """, [selector, "height" if rows else "width"])
    assert driver.execute("return document.elementFromPoint(arguments[0], arguments[1])?.matches(arguments[2]);",
                          [x, y, selector]), f"{selector} is covered at the drag origin"
    distance = round(span * points / 100)
    driver.command("POST", "/actions", {"actions": [{
        "type": "pointer", "id": "pane-divider", "parameters": {"pointerType": "mouse"},
        "actions": [
            {"type": "pointerMove", "duration": 0, "x": x, "y": y},
            {"type": "pointerDown", "button": 0},
            {"type": "pointerMove", "duration": 160,
             "x": x if rows else x + distance, "y": y + distance if rows else y},
            {"type": "pointerUp", "button": 0},
        ],
    }]})


def split_balance(driver, left, right, *, control="#split-balance", axis="width"):
    return driver.execute("""
        const range = document.querySelector(arguments[2]);
        const left = document.querySelector(arguments[0]).getBoundingClientRect()[arguments[3]];
        const right = document.querySelector(arguments[1]).getBoundingClientRect()[arguments[3]];
        return {share: Number(range.value), geometry: 100 * left / (left + right)};
    """, [left, right, control, axis])


def set_split_balance_with_keys(driver, left, right, share, *, control="#split-balance", axis="width"):
    driver.execute("document.body.scrollTop = 0;")
    driver.click(control)
    assert driver.execute("return document.activeElement.id") == control[1:]
    keys = []
    # The click may set a value. Move one step away first so the native
    # keyboard must perform the last adjustment even if the click hit the requested share.
    current = split_balance(driver, left, right, control=control, axis=axis)["share"]
    if current == share:
        keys.append("\ue012")  # ArrowLeft
        current -= 1
    key = "\ue014" if current < share else "\ue012"
    keys.extend([key] * abs(current - share))
    actions = [{"type": kind, "value": key} for key in keys for kind in ("keyDown", "keyUp")]
    driver.command("POST", "/actions", {"actions": [{"type": "key", "id": "split-balance-keys", "actions": actions}]})

    def resized_split():
        value = split_balance(driver, left, right, control=control, axis=axis)
        return value if value["share"] == share and abs(value["geometry"] - share) < 1 else None

    wait_for(resized_split, "native range keys did not resize both visible panes")


# Observe the two Linux Tauri IPC replies without consuming their bodies or
# changing what the application receives. Retain only owner and stamp data.
RECOVERY_RECEIPT = """
const original = window.fetch;
const trace = {requests: [], acks: []};
window.__aetherRecoveryReceipt = trace;
window.__aetherStopRecoveryReceipt = () => {
    window.fetch = original;
    delete window.__aetherRecoveryReceipt;
    delete window.__aetherStopRecoveryReceipt;
};
window.fetch = function(url, init) {
    const pending = original.apply(this, arguments);
    const path = String(url);
    const recover = path === 'ipc://localhost/recover_shell';
    if (!recover && path !== 'ipc://localhost/ack_shell') return pending;
    const request = JSON.parse(init.body);
    if (recover) trace.requests.push(request.owner);
    pending.then(async response => {
        const ok = response.headers.get('Tauri-Response') === 'ok';
        if (!ok) {
            trace.error = (await response.clone().text()).slice(0, 200);
        } else if (recover) {
            const {owner, frame} = await response.clone().json();
            const packed = typeof frame === 'string';
            const grid = packed ? JSON.parse(frame) : frame;
            const stamp = packed ? grid.stamp : grid;
            trace.snapshot = {owner, session: stamp.session, epoch: String(stamp.epoch),
                version: stamp.version, revision: String(stamp.revision), screen: stamp.screen,
                full: packed ? grid.kind === 'snapshot' : Array.isArray(grid.rows) && !('base_revision' in grid)};
        } else if (trace.acks.length < 16) {
            trace.acks.push({owner: request.owner, revision: String(request.revision)});
        }
    }).catch(error => {trace.error = String(error);});
    return pending;
};
"""


def recover_alternate(driver, transport):
    driver.execute(RECOVERY_RECEIPT)
    try:
        assert driver.execute("return !document.querySelector('#recover').disabled"), "Recover is disabled"
        # Keep activation independent of the preceding pointer capture.
        driver.type("#recover", "\ue007")
        def acknowledged():
            receipt = driver.execute("return window.__aetherRecoveryReceipt")
            if receipt.get("error"):
                raise AssertionError(receipt)
            snapshot = receipt.get("snapshot")
            if not snapshot:
                return None
            assert len(receipt["requests"]) == 1, receipt
            previous, owner = receipt["requests"][0], snapshot["owner"]
            assert previous["session"] == owner["session"] == snapshot["session"], receipt
            assert previous["epoch"] == owner["epoch"] == int(snapshot["epoch"]), receipt
            assert previous["generation"] < owner["generation"], receipt
            assert snapshot["full"] and snapshot["screen"] == "alternate", receipt
            assert (snapshot["version"] == 3) == (transport == "poll"), receipt
            ack = {"owner": owner, "revision": snapshot["revision"]}
            return snapshot if ack in receipt["acks"] else None
        try:
            return wait_for(acknowledged, "the native alternate recovery snapshot was not acknowledged")
        except AssertionError as error:
            trace = driver.execute("return window.__aetherRecoveryReceipt")
            raise AssertionError(str(error), trace, driver.execute(READ)["status"]) from error
    finally:
        driver.execute("window.__aetherStopRecoveryReceipt()")


def alternate_screen_drag(driver, owned, primary_pixel, shell_pid, transport):
    """Switch an owned PTY while a real pointer is still dragging on its Canvas."""
    entering, leaving, ready = (owned / name for name in ("enter-alt", "leave-alt", "ready-alt"))
    enter_path, leave_path, ready_path = (shlex.quote(str(path)) for path in (entering, leaving, ready))
    continued = owned / "continue-alt"
    continue_path = shlex.quote(str(continued))
    r, g, b, _ = primary_pixel
    command = (
        f"printf '\\033[H\\033[48;2;{r};{g};{b}m  \\033[0m'; "
        f"printf '%s' \"$$\" > {ready_path}; "
        f"while [ ! -e {enter_path} ]; do sleep .05; done; "
        "printf '\\033[?1049h\\033[H\\033[48;2;91;135;47m  \\033[0mAETHER_ALT_DRAG\\r\\n'; "
        f"while [ ! -e {continue_path} ]; do sleep .05; done; "
        "printf '\\033[H\\033[48;2;143;97;62m  \\033[0mAETHER_AFTER_RECOVERY\\r\\n'; "
        f"while [ ! -e {leave_path} ]; do sleep .05; done; printf '\\033[?1049l'"
    )
    driver.type("#input", command)
    driver.click("#send")
    wait_for(lambda: ready.exists() and ready.read_text() == str(shell_pid),
             "the owned shell did not reach the alternate-screen gate")
    wait_for(lambda: driver.execute(READ)["pixel"] == primary_pixel,
             "the drag fixture did not paint its primary Canvas")
    assert driver.execute(READ)["transport"] == transport
    driver.execute("document.querySelector('#active-pane canvas').scrollIntoView({block:'center'});")
    point = visible_terminal_point(driver)

    def pointer(actions):
        driver.command("POST", "/actions", {"actions": [{
            "type":"pointer", "id":"screen-drag", "parameters":{"pointerType":"mouse"}, "actions":actions,
        }]})

    def selection():
        return driver.execute("""
            return [document.querySelector('#terminal-selection').childElementCount,
                    document.querySelector('#copy-selection').disabled];
        """)

    alternate_pixel = [91, 135, 47, 255]
    try:
        try:
            pointer([{"type": "pointerMove", "duration": 0, **point},
                     {"type": "pointerDown", "button": 0},
                     {"type": "pointerMove", "duration": 60, "x": point["x"] + 36, "y": point["y"]}])
            wait_for(lambda: selection()[0] > 0, "the real pointer did not start a primary selection")
            entering.touch()
            wait_for(lambda: driver.execute(READ)["pixel"] == alternate_pixel,
                     "the active drag kept the primary Canvas visible after DECSET 1049")
            assert selection() == [0, True], "the alternate screen inherited the primary selection"
        finally:
            pointer([{"type": "pointerUp", "button": 0}])
        assert selection() == [0, True], "pointer release committed a retired primary selection"
        snapshot = recover_alternate(driver, transport)
        assert driver.execute(READ)["pixel"] == alternate_pixel and selection() == [0, True]
        continued.touch()
        wait_for(lambda: driver.execute(READ)["pixel"] == [143, 97, 62, 255],
                 "the recovered attachment did not paint fresh alternate PTY output")
        assert selection() == [0, True], "fresh alternate output revived the retired drag"
    finally:
        entering.touch(exist_ok=True)
        continued.touch(exist_ok=True)
        leaving.touch(exist_ok=True)
    wait_for(lambda: driver.execute(READ)["pixel"] == primary_pixel,
             "DECRST 1049 did not restore the original primary Canvas")
    state = driver.execute(READ)
    assert state["transport"] == transport and state["writable"]
    receipt = owned / "after-recovery-input"
    driver.type("#ime-input", f"printf '%s' \"$$\" > {shlex.quote(str(receipt))}\ue007")
    wait_for(lambda: receipt.exists() and receipt.read_text() == str(shell_pid),
             "the recovered attachment did not deliver fresh keyboard input to the original PTY")
    print(json.dumps({"case": "AETHER.ALTERNATE.DRAG_RECOVERY", "pty": shell_pid,
                      "transport": transport, "revision": snapshot["revision"],
                      "generation": snapshot["owner"]["generation"], "input_confirmed": True}), flush=True)


def exercise_channel_drag(driver, owned):
    driver.click("#open")
    wait_for(lambda: driver.execute(READ)["writable"], "the Channel shell did not open")
    color = [206, 48, 70, 255]
    pid, started = write_from_current_tab(driver, owned / "channel.pid", color)
    assert started
    alternate_screen_drag(driver, owned, color, pid, "channel")
    assert birth(pid) == started, "channel recovery replaced the owned shell"


def exercise(driver, owned):
    def state():
        return driver.execute(READ)

    def marker_on_screen(marker, absent, color):
        def sample():
            s = state()
            return (s["transport"] == "channel" and s["dump"].splitlines().count(marker) == 1
                    and absent not in s["dump"] and s["pixel"] == color)
        def snapshot():
            driver.click("#copy-visible")
            return sample()
        try:
            return wait_for(snapshot, f"native grid/canvas did not isolate {marker}")
        except AssertionError as error:
            raise AssertionError(f"{error}\n{json.dumps(state(), ensure_ascii=False)}") from error

    def launch(column, color, marker, pid_path):
        r, g, b, _ = color
        cmd = (f"stty -echo; printf '%s' \"$$\" > {shlex.quote(str(pid_path))}; "
               f"printf '\\033[2J\\033[H\\033[48;2;{r};{g};{b}m%20s\\033[0m\\r\\n%s\\r\\n' '' {marker}")
        assert state()["writable"]
        driver.type("#input", cmd)
        driver.click("#send")
        return wait_for(lambda: pid_path.is_file() and pid_path.stat().st_size > 0, f"owned shell {column} never started")

    def list_shells(n):
        driver.click("#manage-local")
        def roster():
            s = state()
            return s if s["chooser"] and len(s["options"]) == n else None
        return wait_for(roster, f"expected {n} local shell choices")

    def detach():
        driver.click("#detach")
        wait_for(lambda: state()["status"].startswith("View detached."), "view did not detach")

    def search_archive(query):
        driver.clear("#history-find-query")
        driver.type("#history-find-query", query)
        driver.click("#history-find")

    def select(label):
        assert re.fullmatch(r"[1-9][0-9]{0,9}", label)
        before = state()
        assert label in before["options"]
        if before["selected"] != label:
            # WebDriver focuses the real select and dispatches Home or End.
            # No synthetic DOM assignment or reliance on a native popup rect.
            key = "\ue011" if label == before["options"][0] else "\ue010"
            driver.type("#local-shell-selection", key)
        wait_for(lambda: state()["selected"] == label and state()["choose"], "explicit selection was not accepted")
        driver.click("#attach-selected-local")
        wait_for(lambda: "view-only" in state()["status"], "retained view was not read-only")

    driver.click("#open")
    wait_for(lambda: state()["writable"], "first local shell did not open")
    archive_query = "AETHER_ARCHIVE_NEEDLE"
    archive_command = ("stty -echo; printf 'older %s%s\\r\\n' AETHER_ARCHIVE_ NEEDLE; seq 1 90; "
                       "printf 'newer %s%s\\r\\n' AETHER_ARCHIVE_ NEEDLE; seq 91 124; "
                       "printf 'TERM profile: %s %s\\r\\n' \"$TERM\" \"$(tput colors)\"; "
                       "printf '%s%s\\r\\n' AETHER_HISTORY_ READY")
    driver.type("#input", archive_command)
    driver.click("#send")

    def archived():
        driver.click("#copy-visible")
        rows = state()["dump"].splitlines()
        return "AETHER_HISTORY_READY" in rows and "TERM profile: jterm-256color 256" in rows

    wait_for(archived, "the real PTY did not publish its terminfo profile and retained output")
    driver.click("#history-refresh")
    wait_for(lambda: state()["dump"].count(archive_query) == 2,
             "native history reader did not show scrolled PTY output")
    search_archive(archive_query)
    wait_for(lambda: state()["selected_history"] == archive_query and state()["selection_context"] == "newer ",
             "native find did not select the newest retained match")
    driver.type("#input", "printf 'later %s%s\\r\\n' AETHER_ARCHIVE_ NEEDLE; seq 1 52; "
                "printf '\\033[H\\033[48;2;17;33;49m \\033[0m'")
    driver.click("#send")
    wait_for(lambda: state()["pixel"] == [17, 33, 49, 255], "live output did not advance the real archive")
    driver.click("#history-find-older")
    wait_for(lambda: state()["selected_history"] == archive_query and state()["selection_context"] == "older ",
             "native find did not cross the archive page boundary")
    # The same query searched as a literal and a regex keeps two distinct
    # entries. Browsing them must leave the current snapshot undisturbed.
    field = "#history-find-query"

    def search_options():
        return driver.execute("""
            return [document.querySelector('#history-find-query').value,
                    document.querySelector('#history-find-case').checked,
                    document.querySelector('#history-find-regex').checked];
        """)

    driver.click("#history-find-case")
    driver.click("#history-find-regex")
    driver.click("#history-find")
    wait_for(lambda: "Match selected" in state()["find_status"] and state()["selection_context"] == "later ",
             "the second search did not see newly archived text")
    snapshot = state()["dump"]
    driver.click("#history-find-regex")
    driver.clear(field)
    driver.type(field, "unfinished 草稿")
    for key, expected in (("\ue013", [archive_query, False, True]),
                          ("\ue013", [archive_query, True, False]),
                          ("\ue015", [archive_query, False, True]),
                          ("\ue015", ["unfinished 草稿", False, False])):
        driver.type(field, key)
        assert search_options() == expected, (search_options(), expected)
        assert state()["dump"] == snapshot and "Press Enter" in state()["find_status"]
    driver.clear(field)
    driver.click("#history-find-case")
    print(json.dumps({"history_recall_exact_flags": True, "history_recall_draft": True}), flush=True)
    a, b = "AETHER_NATIVE_LOCAL_A", "AETHER_NATIVE_LOCAL_B"
    red, blue = [206, 48, 70, 255], [31, 96, 208, 255]
    a_pid_path, b_pid_path = owned / "a.pid", owned / "b.pid"
    forbidden_a, forbidden_b = owned / "forbidden-a", owned / "forbidden-b"
    draft_a, draft_b = (f"printf cross > {shlex.quote(str(path))}" for path in (forbidden_a, forbidden_b))
    launch("A", red, a, a_pid_path)
    marker_on_screen(a, b, red)
    a_pid, a_birth = shell_identity(a_pid_path)
    assert a_birth is not None
    driver.click("#recover")
    wait_for(lambda: state()["status"].startswith("Output snapshot recovered"), "local channel snapshot recovery did not complete")
    assert birth(a_pid) == a_birth, "channel recovery replaced the owned shell"
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "first command adoption not settled")
    old_pixel = state()["fifth_row_pixel"]
    green = [38, 152, 87, 255]
    driver.type("#input", "printf '\\033[5;1H\\033[48;2;38;152;87m%20s\\033[0m\\033[3;1H' ''")
    driver.click("#send")
    assert old_pixel != green, "single-row update fixture already painted"
    wait_for(lambda: state()["fifth_row_pixel"] == green, "single-row PTY color did not reach Canvas")
    marker_on_screen(a, b, red)
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "single-row edit adoption not settled")
    driver.type("#input", ("printf '\\033[7;1H\\033[38;2;193;56;219;4:2;58:2::100:223:71m%080d"
                           "\\033[0m%s\\033[9;1H' 0 'AETHER_V4_WRAP_尾'"))
    driver.click("#send")

    def wrapped_rendition(color):
        driver.click("#copy-visible")
        if "0" * 80 + "AETHER_V4_WRAP_尾" not in state()["dump"]:
            return False
        painted = driver.execute("""
            const canvas = document.querySelector('main canvas');
            const scale = canvas.width / parseFloat(canvas.style.width);
            const ctx = canvas.getContext('2d');
            const sample = row => Array.from(ctx.getImageData(Math.floor(5.5 * scale),
                Math.floor((6 * 24 + row + 0.5) * scale), 1, 1).data);
            return [sample(21), sample(22), sample(23)];
        """)
        return painted[0] == painted[2] == color and painted[1] != color

    wait_for(lambda: wrapped_rendition([100, 223, 71, 255]),
             "v4 wrapped wide text and truecolor double underline did not reach native WebKit")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "styled wrap edit adoption not settled")
    driver.type("#input", ("printf '\\033[7;1H\\033[38;2;193;56;219;4:2;58:5:42m%080d"
                           "\\033[0m\\033[9;1H' 0"))
    driver.click("#send")
    wait_for(lambda: wrapped_rendition([0, 215, 135, 255]),
             "v4 indexed underline update did not repaint the unchanged text and span")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "underline update adoption not settled")
    driver.type("#input", ("printf '\\033[11;1He'; sleep 0.12; printf '\\314\\201 \\360\\237\\221\\251'; "
                           "sleep 0.12; printf '\\342\\200\\215'; sleep 0.12; "
                           "printf '\\360\\237\\222\\273!\\033[9;1H'"))
    driver.click("#send")

    def composed_cells():
        driver.click("#copy-visible")
        return "e\u0301 👩‍💻!" in state()["dump"]

    wait_for(composed_cells, "fragmented combining text and a wide joined emoji did not survive v4 copy")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "cluster edit adoption not settled")
    driver.type("#input", ("printf '\\033[12;1H.GH!Z\\033[12;2H\\342\\231\\245'; "
                           "sleep 0.12; printf '\\357\\270\\217\\033[13;1H.AB!Y"
                           "\\033[13;2H\\342\\214\\232'; sleep 0.12; "
                           "printf '\\357\\270\\216\\033[9;1H'"))
    driver.click("#send")

    def late_width_cells():
        driver.click("#copy-visible")
        output = state()["dump"]
        return ".♥️!Z" in output and ".⌚︎B!Y" in output

    wait_for(late_width_cells, "v4 did not copy the revised VS16 and VS15 cell widths")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "variation selector edit adoption not settled")
    driver.type("#input", draft_a)
    detach()

    first = list_shells(1)
    assert first["second"], "second open was not expressly available"
    driver.click("#open-second-local")
    wait_for(lambda: state()["status"].startswith("Second local shell opened"), "explicit second local shell did not open")
    assert state()["writable"] and state()["draft"] == ""
    launch("B", blue, b, b_pid_path)
    marker_on_screen(b, a, blue)
    search_archive(archive_query)
    wait_for(lambda: state()["find_status"] == "No matches in retained history.", "history search leaked the other shell")
    assert state()["selected_history"] != archive_query
    b_pid, b_birth = shell_identity(b_pid_path)
    assert b_birth is not None and b_pid != a_pid
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "second command adoption not settled")
    driver.type("#input", draft_b)

    choices = list_shells(2)
    assert choices["writable"], "opening the roster revoked the current input lease"
    assert not choices["choose"] and not choices["second"] and choices["selected"] == "", "ambiguous choice was implicitly authorized"
    a_label, b_label = sorted(choices["options"], key=int)
    assert a_label == first["options"][0] and a_label != b_label
    select(a_label)
    marker_on_screen(a, b, red)
    current = state()
    assert current["fifth_row_pixel"] == green, "reattaching lost the edited row"
    assert birth(a_pid) == a_birth
    assert not current["writable"] and not current["resize"] and current["draft"] == draft_a
    try:
        driver.click("#send")
    except ProtocolError as err:
        if err.error not in {"element not interactable", "invalid element state"}:
            raise
    choices = list_shells(2)
    assert not choices["choose"] and choices["selected"] == ""
    select(b_label)
    marker_on_screen(b, a, blue)
    current = state()
    assert current["fifth_row_pixel"] != green, "a dirty row leaked into the other shell"
    assert birth(b_pid) == b_birth
    assert not current["writable"] and not current["resize"] and current["draft"] == draft_b
    assert not forbidden_a.exists() and not forbidden_b.exists(), "a parked draft executed"
    close_without_stale_presentation(driver, state, (b_pid, b_birth), (a_pid, a_birth), "second owned shell not reaped")
    select(list_shells(1)["options"][0])
    marker_on_screen(a, b, red)
    assert state()["draft"] == draft_a and birth(a_pid) == a_birth
    close_without_stale_presentation(driver, state, (a_pid, a_birth), (b_pid, b_birth), "first owned shell not reaped")
    list_shells(0)
    assert not forbidden_a.exists() and not forbidden_b.exists(), "a parked draft executed"

    driver.click("#open")
    wait_for(lambda: state()["writable"] and len(state()["tabs"]) == 1, "initial shell tab did not open")
    a_tab = state()["current_tab"]
    a_identity = write_from_current_tab(driver, owned / "tab-a.pid", red)
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "first tab input still pending")
    split_gate = owned / "advance-inactive-pane"
    gate = shlex.quote(str(split_gate))
    inactive_command = (f"(n=0; while [ \"$n\" -lt 200 ] && [ ! -e {gate} ]; do "
                        f"n=$((n+1)); sleep .05; done; if [ -e {gate} ]; then "
                        "printf '\\033[5;1H\\033[48;2;38;152;87m%20s\\033[0m\\033[3;1H' ''; fi) &")
    driver.type("#input", inactive_command)
    driver.click("#send")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "inactive output job was not admitted")
    driver.type("#input", draft_a)
    driver.click("#new-local-tab")
    wait_for(lambda: state()["writable"] and len(state()["tabs"]) == 2 and state()["current_tab"] != a_tab,
             "new shell tab did not get its own lease")
    b_tab = state()["current_tab"]
    assert state()["draft"] == ""
    b_identity = write_from_current_tab(driver, owned / "tab-b.pid", blue)
    assert b_identity[0] != a_identity[0]
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "second tab input still pending")
    driver.type("#input", draft_b)

    driver.click("#split-local")

    def split_with_b_active():
        s = state()
        return s["split"] == "right" and s["peer_x"] < s["active_x"] and s["pixel"] == blue and s["peer_pixel"] == red

    wait_for(split_with_b_active, "two native panes did not show their separate canvases")
    balance = split_balance(driver, "#peer-pane", "#active-pane")
    assert balance["share"] == 50 and abs(balance["geometry"] - 50) < 1, balance
    # Drag the actual divider without changing the writable shell or its
    # draft. Keep the keyboard slider case below as a separate assertion.
    driver.execute("document.body.scrollTop = 0;")
    drag_pane_divider(driver, "#pane-divider", 12)
    dragged = split_balance(driver, "#peer-pane", "#active-pane")
    assert dragged["share"] == 62 and abs(dragged["geometry"] - 62) < 1, dragged
    assert state()["current_tab"] == b_tab and state()["draft"] == draft_b and state()["writable"]
    assert state()["peer_geometry"] == "80x24"
    assert driver.execute("return localStorage.getItem('aether.split-share.columns.v1');") == "62"
    print(json.dumps({"case": "AETHER.TWO_PANES.POINTER_DIVIDER", "left_share": dragged["share"],
                      "draft_and_writer_retained": True}), flush=True)
    set_split_balance_with_keys(driver, "#peer-pane", "#active-pane", 62)
    assert state()["current_tab"] == b_tab and state()["writable"]
    assert state()["draft"] == draft_b and state()["peer_geometry"] == "80x24"
    assert state()["peer_fifth_row_pixel"] != green
    split_gate.touch()
    wait_for(lambda: state()["peer_fifth_row_pixel"] == green, "inactive pane did not present new PTY output")
    assert state()["pixel"] == blue and state()["fifth_row_pixel"] != green
    assert state()["peer_geometry"] == "80x24"
    for selector, value in [("#cols", "84"), ("#rows", "12")]:
        driver.clear(selector)
        driver.type(selector, value)
    driver.click("#resize")
    wait_for(lambda: state()["cursor"].startswith("84 × 12"), "split resize never reached the active PTY")
    assert state()["peer_geometry"] == "80x24"
    driver.click("#focus-peer-pane")

    def split_with_a_active():
        s = state()
        return (s["current_tab"] == a_tab and s["focused"] == "ime-input"
                and s["split"] == "left" and s["active_x"] < s["peer_x"] and s["peer_geometry"] == "84x12")

    wait_for(split_with_a_active, "clicking the inactive pane did not transfer input and focus")
    balance = split_balance(driver, "#active-pane", "#peer-pane")
    assert balance["share"] == 62 and abs(balance["geometry"] - 62) < 1, balance
    print(json.dumps({"case": "AETHER.TWO_PANES.KEYBOARD_BALANCE", "left_share": balance["share"],
                      "held_when_writer_changed": True}), flush=True)
    assert state()["cursor"].startswith("80 × 24")
    assert state()["resize"] and state()["draft"] == draft_a
    assert write_from_current_tab(driver, owned / "tab-a-return.pid") == a_identity
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "first tab return input still pending")
    click_tab(driver, b_tab)
    assert state()["draft"] == draft_b
    assert write_from_current_tab(driver, owned / "tab-b-return.pid") == b_identity
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "second tab return input still pending")
    close_without_stale_presentation(driver, state, b_identity, a_identity, "closed writable tab was not reaped")
    click_tab(driver, a_tab)
    assert state()["tabs"] == [a_tab]
    assert write_from_current_tab(driver, owned / "tab-a-after-close.pid") == a_identity
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "surviving tab input still pending")
    close_without_stale_presentation(driver, state, a_identity, b_identity, "surviving owned tab was not reaped")
    assert not forbidden_a.exists() and not forbidden_b.exists(), "a writable tab replayed another draft"
    print(json.dumps({"native_webkitgtk": True, "owned_local_ptys": 2,
                      "native_pty_terminfo_profile": True,
                      "local_frames_delivered_by_tauri_channel": True,
                      "local_channel_recovers_same_pty": True,
                      "distinct_canvas_colors_and_markers": True, "explicit_view_only_reattach": True,
                      "direct_view_switch_from_live_roster": True,
                      "writable_tabs_return_to_same_owned_shell": True,
                      "writable_surviving_tab_after_close": True,
                      "split_pane_focus_and_resize_isolated": True,
                      "inactive_split_pane_streams_new_output": True,
                      "native_history_find_pages_and_session_isolation": True,
                      "native_history_find_keeps_its_source_while_output_appends": True,
                      "native_history_reads_archived_pty_output": True,
                      "native_v4_soft_wrap_wide_copy_and_double_underline": True,
                      "native_v4_truecolor_and_indexed_underline": True,
                      "native_v4_fragmented_combining_and_wide_cluster": True,
                      "native_v4_late_variation_selector_growth_and_contraction": True,
                      "single_row_canvas_update_and_reattach": True,
                      "parked_drafts_isolated": True, "closed_canvas_and_status_cleared": True,
                      "owned_direct_children_reaped": True}), flush=True)


def prepare_hyperlink_handler(owned, env):
    applications = Path(env["XDG_DATA_HOME"]) / "applications"
    applications.mkdir(mode=0o700)
    handler = owned / "record-hyperlink"
    handler.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> \"$HOME/opened-hyperlinks\"\n")
    handler.chmod(0o700)
    name = "aether-hyperlink-fixture.desktop"
    (applications / name).write_text(
        f"[Desktop Entry]\nType=Application\nName=Aether hyperlink fixture\nExec={handler} %u\n"
        "MimeType=x-scheme-handler/https;\nNoDisplay=true\n")
    (Path(env["XDG_CONFIG_HOME"]) / "mimeapps.list").write_text(
        f"[Default Applications]\nx-scheme-handler/https={name};\n")


def exercise_hyperlinks(driver, owned):
    target = "https://aether-hyperlink.test/visible-target"
    opened = owned / "opened-hyperlinks"
    driver.click("#open")
    wait_for(lambda: driver.execute(READ)["transport"] == "channel", "hyperlink fixture shell did not attach")
    driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
    driver.click("#reveal-cursor")
    point = driver.execute("""
        const canvas = document.querySelector('main canvas');
        const rect = canvas.getBoundingClientRect(), clip = canvas.parentElement.getBoundingClientRect();
        const y = (Math.max(0, rect.top, clip.top) + Math.min(innerHeight, rect.bottom, clip.bottom)) / 2;
        return {row:Math.floor((y - rect.top) * 24 / rect.height), col:10};
    """)
    assert 0 <= point["row"] < 24

    def write_link(uri, marker, *, concealed=False):
        # The PTY can echo the command before stty takes effect. Only printf's
        # output should contain the marker that proves this frame arrived.
        encoded = "".join(f"\\{byte:03o}" for byte in marker.encode("ascii"))
        if concealed:
            # The same link spans a hidden first character and a visible
            # suffix. Its identifier remains present in the displayed row.
            encoded = r"\033[8mX\033[28m" + encoded
            marker = " " + marker
        driver.type("#input", (f"stty -echo; printf '\\033[2J\\033[{point['row']+1};{point['col']+1}H"
                               f"\\033]8;;%s\\007{encoded}\\033]8;;\\007' {shlex.quote(uri)}"))
        driver.click("#send")

        def painted():
            driver.click("#copy-visible")
            rows = driver.execute(READ)["dump"].split("\n")
            return (point["row"] < len(rows)
                    and rows[point["row"]].startswith(" " * point["col"] + marker))

        wait_for(painted, "hyperlink fixture text did not paint at the target cell")

    def hover(pressed=False):
        driver.click("#reveal-cursor")
        geometry = driver.execute(f"""
            const canvas = document.querySelector('main canvas'), rect = canvas.getBoundingClientRect();
            const x = Math.floor(rect.left + ({point['col']} + 0.5) * rect.width / 80);
            const y = Math.floor(rect.top + ({point['row']} + 0.5) * rect.height / 24);
            return document.elementFromPoint(x,y) === canvas ? {{x,y}} : null;
        """)
        assert geometry, "hyperlink fixture cell is clipped"
        move = {"type": "pointerMove", "origin": "viewport", "duration": 0, **geometry}
        pointer = {"type": "pointer", "id": "aether-link-pointer", "parameters": {"pointerType": "mouse"},
                   "actions": [move]}
        actions = [pointer]
        if pressed:
            pointer["actions"] += [{"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]
            actions.append({"type": "key", "id": "aether-link-keys", "actions": [
                {"type": "keyDown", "value": "\ue009"}, {"type": "pause", "duration": 0},
                {"type": "pause", "duration": 0}, {"type": "keyUp", "value": "\ue009"}]})
        else:
            # An empty hint is also the initial state. Observe delivery of the
            # plain move at this cell before testing a stationary Ctrl press.
            driver.execute("""
                const canvas = document.querySelector('main canvas');
                const {x, y} = arguments[0];
                const controller = new AbortController();
                const options = {passive:true, signal:controller.signal};
                const probe = window.__aetherLinkMove = {controller, hit:false};
                canvas.addEventListener('pointermove', event => {
                    probe.hit = event.isTrusted && !event.ctrlKey && !event.buttons &&
                        !event.altKey && !event.shiftKey && !event.metaKey &&
                        event.clientX === x && event.clientY === y;
                }, options);
                canvas.addEventListener('pointerleave', () => { probe.hit = false; }, options);
            """, [geometry])
        try:
            driver.command("POST", "/actions", {"actions": actions})
            driver.command("DELETE", "/actions")
            if not pressed:
                wait_for(lambda: driver.execute("return window.__aetherLinkMove.hit;"),
                         "plain pointer move did not reach the hyperlink cell")
        finally:
            if not pressed:
                driver.execute("window.__aetherLinkMove.controller.abort(); delete window.__aetherLinkMove;")

    def verify_hint(uri):
        # Keep the pointer on the same cell through both modifier transitions.
        def hint():
            return driver.execute("""
                const canvas = document.querySelector('main canvas');
                const line = document.querySelector('#terminal-link-hint');
                return [canvas.title, canvas.style.cursor, !line.hidden];
            """)

        hover()
        empty = ["", "", False]
        assert hint() == empty, "plain hover must not advertise a link"
        keyboard = {"type": "key", "id": "aether-link-keys"}
        try:
            driver.command("POST", "/actions", {"actions": [
                {**keyboard, "actions": [{"type": "keyDown", "value": "\ue009"}]}
            ]})
            expected = [f"Ctrl-click to open {uri}", "pointer", True] if uri else empty
            wait_for(lambda: hint() == expected, "Ctrl-hover did not match the visible OSC 8 link")
            driver.command("POST", "/actions", {"actions": [
                {**keyboard, "actions": [{"type": "keyUp", "value": "\ue009"}]}
            ]})
            wait_for(lambda: hint() == empty, "link hint survived Ctrl release")
        finally:
            driver.command("DELETE", "/actions")

    write_link(target, "VALID_LINK")
    verify_hint(target)
    assert not opened.exists(), "hover opened the URI without a click"
    hover(pressed=True)
    wait_for(lambda: opened.is_file() and opened.read_text().splitlines() == [target],
             "explicit hyperlink did not reach the native default handler")
    write_link(target + "/hidden", "VISIBLE_SUFFIX", concealed=True)
    verify_hint(None)
    hover(pressed=True)
    assert opened.read_text().splitlines() == [target], "a concealed cell opened a URI"
    write_link("https://user@aether-hyperlink.test/rejected", "REFUSED_LINK")
    verify_hint(None)
    hover(pressed=True)
    assert opened.read_text().splitlines() == [target], "a rejected target reached the handler"
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)["status"].startswith("Terminal closed"), "hyperlink shell did not close")
    print(json.dumps({"native_v4_osc8_visible_and_opens_once": True,
                      "native_v4_osc8_concealed_inert": True,
                      "native_v4_osc8_credentials_fail_closed": True}), flush=True)


def geometry_receipt(driver, selector, point=None):
    """Bounded fixture diagnostics: geometry and element roles, no input or output."""
    try:
        return driver.execute(f"""
            const canvas = document.querySelector({json.dumps(selector)});
            const box = node => node ? Array.from(
                ['left','top','width','height'], k => Math.round(node.getBoundingClientRect()[k])
            ) : null;
            const viewport = canvas?.closest('.viewport, #history-viewport, #peer-pane');
            const rect = canvas?.getBoundingClientRect(), clip = viewport?.getBoundingClientRect();
            let point = {json.dumps(point)};
            if (!point && canvas?.id === 'history-canvas') {{
                const first = Number(canvas.dataset.firstRow);
                if (Number.isInteger(first)) point = [
                    Math.floor(rect.left + 9.5 * 12), Math.floor(rect.top + (1 - first) * 24 + 12),
                ];
            }}
            if (!point && rect && clip) {{
                // The two-row Chat dock has thick borders. Intersect the actual
                // scrollport with the canvas and window, excluding those borders.
                const x0 = clip.left + viewport.clientLeft, y0 = clip.top + viewport.clientTop;
                const left = Math.max(0, rect.left, x0), right = Math.min(innerWidth, rect.right, x0 + viewport.clientWidth);
                const top = Math.max(0, rect.top, y0), bottom = Math.min(innerHeight, rect.bottom, y0 + viewport.clientHeight);
                if (left < right && top < bottom) {{
                    // WebKit can reserve an overlay scrollbar hit area inside clientHeight.
                    const x = Math.floor((left + right) / 2);
                    for (const fraction of [0.5, 0.25, 0.75]) {{
                        const candidate = [x, Math.floor(top + (bottom - top) * fraction)];
                        point ??= candidate;
                        if (document.elementFromPoint(...candidate) === canvas) {{
                            point = candidate;
                            break;
                        }}
                    }}
                }}
            }}
            const hit = point && document.elementFromPoint(...point);
            const control = id => document.getElementById(id);
            const role = node => !node ? null : node === canvas ? (canvas.tagName === 'CANVAS' ? 'canvas' : 'target') :
              node === control('ime-input') ? 'ime' : node.closest('#app-header') ? 'header' :
              node.closest('#terminal-stage') ? 'terminal-stage' :
              node.closest('#terminal-history') ? 'history' : node.tagName;
            const chat = control('active-pane')?.dataset.chatSurface;
            const value = id => {{
                const raw = control(id)?.value;
                return /^[0-9]{{1,3}}$/.test(raw ?? '') ? Number(raw) : null;
            }};
            return {{
                inner: [innerWidth, innerHeight], scale: devicePixelRatio,
                bodyScroll: Math.round(document.body.scrollTop),
                rootScroll: Math.round(document.scrollingElement?.scrollTop ?? 0),
                canvas: box(canvas), viewport: box(viewport), point, hit: role(hit),
                focused: role(document.activeElement), scroll: viewport ?
                  [viewport.scrollLeft, viewport.scrollTop, viewport.clientWidth, viewport.clientHeight] : null,
                terminalHidden: control('terminal-panel')?.hidden,
                historyOpen: control('terminal-history')?.open,
                toolsOpen: control('session-tools')?.open,
                chat: ['prompt', 'fullscreen'].includes(chat) ? chat : null,
                fit: control('fit-size')?.checked, rows: value('rows'), cols: value('cols'),
            }};
        """)
    except (ProtocolError, OSError):
        return {"unavailable": True}


def visible_terminal_point(driver):
    def target():
        receipt = geometry_receipt(driver, "#active-pane canvas")
        if receipt.get("hit") == "canvas":
            x, y = receipt["point"]
            return {"x": x, "y": y}

    try:
        return wait_for(target, "terminal canvas has no visible click target")
    except AssertionError as error:
        raise AssertionError(str(error), geometry_receipt(driver, "#active-pane canvas")) from error


def click_visible_terminal(driver):
    point = visible_terminal_point(driver)
    driver.command("POST", "/actions", {"actions": [{
        "type": "pointer", "id": "terminal-pointer", "parameters": {"pointerType": "mouse"},
        "actions": [
            {"type": "pointerMove", "origin": "viewport", "duration": 0, **point},
            {"type": "pointerDown", "button": 0},
            {"type": "pointerUp", "button": 0},
        ],
    }]})
    driver.command("DELETE", "/actions")


def exercise_inline_graphics(driver, owned):
    fixture = owned / "inline-graphics-fixture.py"
    fixture.write_text(r'''
import base64
import os
from pathlib import Path
import select
import struct
import sys
import termios
import time
import tty
import zlib

root = Path(sys.argv[1])
fd = 0
saved = termios.tcgetattr(fd)

def send(data):
    os.write(1, data)

def wait_for_file(name):
    until = time.monotonic() + 45
    while not (root / name).exists():
        if time.monotonic() >= until:
            raise RuntimeError(name)
        time.sleep(0.03)

def expect(reply):
    received = b''
    until = time.monotonic() + 5
    while len(received) < len(reply):
        ready, _, _ = select.select([fd], [], [], max(0, until - time.monotonic()))
        if not ready:
            break
        received += os.read(fd, 128)
    if received != reply:
        raise RuntimeError(repr((received, reply)))

def png_chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

try:
    tty.setraw(fd)
    if os.environ.get('TERM_PROGRAM') != 'aether-kitty':
        raise RuntimeError('the local shell did not advertise Kitty graphics')
    send(b'\x1b[3J\x1b[2J\x1b[H\x1b[?25l\x1b_Ga=q,i=31,f=24,s=1,v=1;AAAA\x1b\\')
    expect(b'\x1b_Gi=31;OK\x1b\\')
    # Multiple solid source pixels on each side keep sampled centers exact
    # when WebKit interpolates at different fractional device pixel positions.
    rgba = base64.b64encode(bytes([240, 28, 80, 255] * 4 + [34, 193, 91, 255] * 4))
    send(b'\x1b[5;2H\x1b_Ga=T,i=41,c=2,r=2,f=32,s=1,v=8,C=1,m=1;' + rgba[:4] + b'\x1b\\')
    send(b'\x1b_Gm=0;' + rgba[4:] + b'\x1b\\\x1b[6n')
    expect(b'\x1b_Gi=41;OK\x1b\\\x1b[5;2R')
    png = (b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', struct.pack('>2I5B', 1, 1, 8, 6, 0, 0, 0))
           + png_chunk(b'IDAT', zlib.compress(bytes([0, 31, 111, 243, 255]))) + png_chunk(b'IEND', b''))
    send(b'\x1b[5;5H\x1b_Ga=T,i=42,c=2,r=1,f=100,C=1;' + base64.b64encode(png) + b'\x1b\\')
    expect(b'\x1b_Gi=42;OK\x1b\\')
    (root / 'inline-ready').write_text(str(os.getpid()))
    wait_for_file('inline-enter-alternate')
    alternate = base64.b64encode(bytes([218, 159, 36]))
    send(b'\x1b[?1049h\x1b[5;5H\x1b_Ga=T,i=42,c=2,r=1,f=24,s=1,v=1,C=1;' + alternate + b'\x1b\\')
    expect(b'\x1b_Gi=42;OK\x1b\\')
    wait_for_file('inline-leave-alternate')
    send(b'\x1b[?1049l')
    wait_for_file('inline-scroll')
    send(b'\x1b[1S')
    wait_for_file('inline-erase')
    send(b'\x1b[2J\x1b[3J')
    (root / 'inline-erased').touch()
    wait_for_file('inline-finish')
except Exception as error:
    (root / 'inline-error').write_text(str(error))
    raise
finally:
    termios.tcsetattr(fd, termios.TCSANOW, saved)
    send(b'\x1b[?25h')
''')
    error = owned / "inline-error"
    red, green, blue = [240, 28, 80, 255], [34, 193, 91, 255], [31, 111, 243, 255]
    amber = [218, 159, 36, 255]
    driver.click("#open")
    original = wait_for(lambda: (state := driver.execute(READ))["writable"] and state["transport"] == "channel" and state,
                        "graphics fixture did not attach to the real local Channel")
    driver.type("#input", f"python3 {shlex.quote(str(fixture))} {shlex.quote(str(owned))}")
    driver.click("#send")

    def pixels(row):
        if error.exists():
            raise AssertionError("PTY graphics fixture: " + error.read_text())
        return driver.execute(f"""
            const canvas = document.querySelector('main canvas');
            const g = canvas.getContext('2d');
            const scale = canvas.width / parseFloat(canvas.style.width);
            const sample = (x,y) => Array.from(g.getImageData(Math.floor(x*scale),Math.floor(y*scale),1,1).data);
            return [sample(22,{row}*24+12), sample(22,{row + 1}*24+12), sample(56,{row}*24+12)];
        """)

    ready = owned / "inline-ready"
    try:
        wait_for(lambda: pixels(4) == [red, green, blue] and ready.is_file() and ready.stat().st_size,
                 "real Kitty RGBA and PNG were not painted in WebKit")
    except AssertionError as failure:
        state = driver.execute(READ)
        raise AssertionError(f"{failure} (PTY ready={ready.exists()}, pixels={pixels(4)}, "
                             f"status={state['status']}, geometry={state['cursor']})") from failure
    child = int(ready.read_text())
    child_birth = birth(child)
    assert child_birth is not None
    (owned / "inline-enter-alternate").touch()
    wait_for(lambda: (painted := pixels(4))[2] == amber and painted[0] != red and painted[1] != green,
             "alternate screen did not show its own Kitty image")
    (owned / "inline-leave-alternate").touch()
    wait_for(lambda: pixels(4) == [red, green, blue], "leaving alternate screen lost the primary images")
    (owned / "inline-scroll").touch()
    wait_for(lambda: pixels(3) == [red, green, blue] and pixels(4)[1] != green,
             "canvas row patches did not move both image resources with PTY scroll")

    driver.clear("#cols")
    driver.type("#cols", "76")
    driver.click("#resize")
    wait_for(lambda: "76 ×" in driver.execute(READ)["cursor"] and pixels(3) == [red, green, blue],
             "full snapshot after terminal resize lost the image resources")

    driver.click("#detach")
    wait_for(lambda: driver.execute("return !document.querySelector('#attach').disabled"),
             "graphics fixture did not detach")
    driver.click("#attach")
    wait_for(lambda: (view := driver.execute(READ))["current_tab"] == original["current_tab"] and
             view["transport"] == "channel" and not view["writable"] and pixels(3) == [red, green, blue],
             "read-only reconnect did not restore the graphics resources for the retained PTY")
    assert birth(child) == child_birth
    (owned / "inline-erase").touch()
    wait_for(lambda: (owned / "inline-erased").exists() and
             all(pixel not in (red, green, blue) for pixel in pixels(3)), "erase did not clear the painted slices")
    (owned / "inline-finish").touch()
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)["status"].startswith("Terminal closed"), "graphics fixture did not close")
    print(json.dumps({"native_inline_graphics_raw_and_png_pixels": True,
                      "native_inline_graphics_pty_reply_order": True,
                      "native_inline_graphics_local_discovery_and_screen_isolation": True,
                      "native_inline_graphics_scroll_resize_erase": True,
                      "native_inline_graphics_readonly_reconnect_same_pty": True,
                      "device_pixel_ratio": driver.execute("return devicePixelRatio")}), flush=True)


def exercise_history_graphics(driver, owned):
    fixture = owned / "history-graphics-fixture.py"
    fixture.write_text(r'''
import base64
import os
from pathlib import Path
import select
import sys
import termios
import time
import tty

root = Path(sys.argv[1])
original = termios.tcgetattr(0)
try:
    tty.setraw(0)
    image = base64.b64encode(bytes([240, 28, 80, 255] * 4 + [34, 193, 91, 255] * 4))
    os.write(1, b'\x1b[?25l\x1b[3J\x1b[2J\x1b[H' + b'x' * 80 + b'XY' +
        b'\x1b_Ga=T,i=51,f=32,s=1,v=8,c=2,r=2,C=1;' + image + b'\x1b\\')
    expected = b'\x1b_Gi=51;OK\x1b\\'
    received = b''
    stop = time.monotonic() + 5
    while len(received) < len(expected):
        ready, _, _ = select.select([0], [], [], max(0, stop - time.monotonic()))
        if not ready:
            break
        received += os.read(0, 128)
    if received != expected:
        raise RuntimeError(repr(received))
    os.write(1, b'\x1b[2;9H' + '🐍hist-image'.encode() +
        b'\x1b[3;13H\x1b[38;2;252;210;9;48;2;17;36;59;8;4;9;53mW' +
        '🧪'.encode() + b'\x1b[28;24;29m.\x1b[55mY\x1b[0m')
    (root / 'history-rendition-ready').touch()
    until = time.monotonic() + 45
    while not (root / 'history-rendition-archive').exists():
        if time.monotonic() >= until:
            raise RuntimeError('waiting to archive rendition fixture')
        time.sleep(.03)
    os.write(1, b'\x1b[24S')
    (root / 'history-raster-ready').write_text(str(os.getpid()))
    until = time.monotonic() + 45
    while not (root / 'history-raster-clear').exists():
        if time.monotonic() >= until:
            raise RuntimeError('waiting for history clear')
        time.sleep(.03)
    os.write(1, b'\x1b[3J\x1b[?25h')
    (root / 'history-raster-cleared').touch()
except Exception as error:
    (root / 'history-raster-error').write_text(str(error))
    raise
finally:
    termios.tcsetattr(0,termios.TCSANOW,original)
''')
    red, green = [240, 28, 80, 255], [34, 193, 91, 255]
    ready = owned / "history-raster-ready"
    error = owned / "history-raster-error"
    driver.click("#open")
    wait_for(lambda: (state := driver.execute(READ))["writable"] and state["transport"] == "channel",
             "retained graphics did not obtain a local Channel")
    driver.type("#input", f"python3 {shlex.quote(str(fixture))} {shlex.quote(str(owned))}")
    driver.click("#send")

    def archived_ready():
        if error.exists():
            raise AssertionError("graphics PTY: " + error.read_text())
        return ready.is_file() and ready.stat().st_size

    def rendition_painted(selector):
        return driver.execute(f"""
            const canvas = document.querySelector({json.dumps(selector)});
            if (!canvas.style.width || !canvas.width) return false;
            const scale = canvas.width / parseFloat(canvas.style.width);
            const row = 2 - Number(canvas.dataset.firstRow ?? 0);
            if (row < 0 || (row+1)*24*scale > canvas.height + 0.001) return false;
            const ctx = canvas.getContext('2d'), background = [17,36,59,255], line = [252,210,9,255];
            const left = Math.ceil(144*scale), right = Math.floor(180*scale);
            const top = Math.ceil(row*24*scale), bottom = Math.floor((row+1)*24*scale);
            const hidden = ctx.getImageData(left,top,right-left,bottom-top).data;
            const pixel = col => ctx.getImageData(Math.floor((col*12+6)*scale),
                Math.floor((row*24+1.5)*scale),1,1).data;
            return hidden.every((value,i) => value === background[i%4]) &&
                pixel(15).every((value,i) => value === line[i]) &&
                pixel(16).every((value,i) => value === background[i]);
        """)

    wait_for(lambda: (owned / "history-rendition-ready").is_file() and rendition_painted("main canvas"),
             "live conceal and overline did not paint at their cell boundaries")
    (owned / "history-rendition-archive").touch()
    wait_for(archived_ready, "graphics did not reach the retained archive")

    def read(first_column):
        return driver.execute(f"""
            const canvas = document.querySelector('#history-canvas'), view = document.querySelector('#history-viewport');
            const output = document.querySelector('#history-output');
            if (view.hidden || canvas.width === 0 || !canvas.style.width) return null;
            const scale = canvas.width / parseFloat(canvas.style.width);
            const row = Number(canvas.dataset.firstRow);
            if (row > 1) return null;
            const sample = (x,y) => Array.from(canvas.getContext('2d').getImageData(
                Math.floor((12*x+6)*scale),Math.floor((24*(y-row)+12)*scale),1,1).data);
            return {{red:sample({first_column},1),green:sample(2,2),text:output.value,
                selected:output.value.slice(output.selectionStart,output.selectionEnd),
                width:parseFloat(canvas.style.width),tile:parseFloat(canvas.style.height),
                page:parseFloat(canvas.parentElement.style.height)}};
        """)

    driver.click("#history-refresh")
    first = wait_for(lambda: (page := read(2)) and page["red"] == red and page["green"] == green and page,
                     "the ordinary history projection did not paint both archived image slices")
    assert first["text"].startswith("x" * 80 + "XY") and "🐍hist-image" in first["text"]
    assert "W🧪.Y" in first["text"] and rendition_painted("#history-canvas")
    assert first["width"] == 80 * 12 and first["tile"] < first["page"]
    # Pixels can exist in a virtualized tile outside the window. Bring the
    # viewport into view, then still perform the real pointer click below.
    driver.execute("document.querySelector('#history-viewport').scrollIntoView({block:'center'});")
    def history_target():
        return driver.execute("""
            const canvas = document.querySelector('#history-canvas'), geo = canvas.getBoundingClientRect();
            const x = Math.floor(geo.left + 9.5*12), y = Math.floor(geo.top + (1-Number(canvas.dataset.firstRow))*24 + 12);
            return document.elementFromPoint(x,y) === canvas ? {x,y} : null;
        """)

    try:
        point = wait_for(history_target, "history viewport clipped the wide-character selection fixture")
    except AssertionError as error:
        raise AssertionError(str(error), geometry_receipt(driver, "#history-canvas")) from error
    driver.command("POST", "/actions", {"actions": [{"id": "history-pointer", "type": "pointer",
        "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "origin": "viewport", "duration": 0, **point},
            {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
    driver.command("DELETE", "/actions")
    wait_for(lambda: read(2)["selected"] == "🐍", "the wide continuation did not select its complete grapheme")

    driver.clear("#cols")
    driver.type("#cols", "52")
    driver.click("#resize")
    shifted = wait_for(lambda: (page := read(30)) and page["width"] == 52 * 12 and
                       page["red"] == red and page["green"] == green and page,
                       "the history image anchor did not follow logical reflow at the new width")
    assert shifted["text"] == first["text"] and shifted["selected"] == "🐍"

    driver.type("#history-find-query", "hist-image")
    driver.click("#history-find")
    hit = wait_for(lambda: (page := read(2)) and page["selected"] == "hist-image" and
                   page["red"] == red and page["green"] == green and page,
                   "the search match did not paint its original archived rows and select its exact text")
    assert hit["width"] == 80 * 12
    (owned / "history-raster-clear").touch()
    wait_for(lambda: (owned / "history-raster-cleared").exists() and driver.execute("""
        return document.querySelector('#history-viewport').hidden && document.querySelector('#history-output').value === '' &&
            document.querySelector('#history-label').textContent.startsWith('History source expired');
    """), "clearing the source did not invalidate the rendered page and selection")
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)["status"].startswith("Terminal closed"), "retained graphics fixture did not close")
    print(json.dumps({"native_history_retained_image_pixels": True,
                      "native_live_and_history_conceal_and_overline": True,
                      "native_history_virtualized_canvas": True,
                      "native_history_projected_reflow_and_selection": True,
                      "native_history_search_uses_original_image_rows": True,
                      "native_history_clear_invalidates_selection": True,
                      "device_pixel_ratio":driver.execute("return devicePixelRatio")}), flush=True)


def exercise_inline_history(driver, owned):
    """Keep distinct source rows in two active PTYs while their live output advances."""
    # Match the native bridge fixture. The foreground program is a local cat
    # reading an owned FIFO. No agent installation, login or network is needed.
    shutil.copy("/bin/cat", owned / "agy")
    tool = owned / "history-feed"
    tool.write_text(r"""#!/usr/bin/python3 -I
import os
from pathlib import Path
import sys

home = Path.home()
tag = int(sys.argv[1])
for row in range(4096):
    print(f"\033[48;2;{row % 256};{row // 256};{tag}m{row:04} line 中文\033[0m")
print(f"\033[2J\033[H\033[48;2;1;2;{tag}mREADY\033[0m", end="", flush=True)
with (home / f"rows-{tag}").open("rb") as source:
    os.dup2(source.fileno(), 0)
os.execv(str(home / "agy"), ["agy"])
""")
    tool.chmod(0o700)

    def state():
        return driver.execute(READ)

    def reading():
        return driver.execute("""
            const canvas = document.querySelector('#inline-history-canvas');
            if (canvas.hidden) return null;
            return {pixel:Array.from(canvas.getContext('2d').getImageData(2, 2, 1, 1).data),
                    width:parseFloat(canvas.style.width)};
        """)

    def feed(stack, tag):
        fifo = owned / f"rows-{tag}"
        os.mkfifo(fifo)
        fd = os.open(fifo, os.O_RDWR | os.O_NONBLOCK)
        stack.callback(os.close, fd)
        driver.type("#input", f"{shlex.quote(str(tool))} {tag}")
        driver.type("#send", "\ue007")
        wait_for(lambda: state()["pixel"] == [1, 2, tag, 255], "foreground fixture did not drain")

        def opened():
            if view := reading():
                return view
            driver.type("#ime-input", "\ue00e")
            return None

        view = wait_for(opened, "Page Up did not open the inline reader")
        for _ in range(6):
            previous = view
            driver.type("#ime-input", "\ue00e")
            view = wait_for(lambda: (current := reading()) and current != previous and current,
                            "Page Up did not move to earlier output")
        assert view["pixel"][2:] == [tag, 255], view
        return fd, view

    with contextlib.ExitStack() as stack:
        driver.type("#open", "\ue007")
        wait_for(lambda: state()["writable"], "first terminal did not open")
        a = state()["current_tab"]
        first, a_view = feed(stack, 123)
        driver.type("#new-local-tab", "\ue007")
        wait_for(lambda: (s := state())["writable"] and s["current_tab"] and s["current_tab"] != a,
                 "second terminal did not open")
        assert reading() is None, "first reader leaked into the second shell"
        b = state()["current_tab"]
        os.write(first, b"\nlate\n" * 48 + b"\033[2J\033[H\033[48;2;11;22;123mLIVE\033[0m")
        second, b_view = feed(stack, 167)
        driver.type("#split-local", "\ue007")
        wait_for(lambda: state()["peer_pixel"] == [11, 22, 123, 255], "new output was missing in the peer pane")
        assert reading() == b_view

        click_tab(driver, a)
        wait_for(lambda: reading() == a_view, "appended output displaced the first reading position")
        assert state()["pixel"] == [11, 22, 123, 255]
        driver.clear("#cols")
        driver.type("#cols", "68")
        driver.type("#resize", "\ue007")
        wait_for(lambda: reading() == dict(a_view, width=68 * 12), "resize lost the visible source row")
        driver.type("#ime-input", "x")
        wait_for(lambda: reading() is None, "typing did not return to live output")
        click_tab(driver, b)
        wait_for(lambda: reading() == b_view, "the second pane lost its independent position")
        click_tab(driver, a)
        assert reading() is None

        os.write(second, b"\033[3J\033[2J\033[H\033[48;2;33;44;167mCLEARED\033[0m")
        wait_for(lambda: state()["peer_pixel"] == [33, 44, 167, 255], "peer history clear was not painted")
        click_tab(driver, b)
        wait_for(lambda: state()["pixel"] == [33, 44, 167, 255], "cleared pane did not return")
        assert reading() is None, "the expired reader returned over the live pane"
        print(json.dumps({"case": "AETHER.INLINE_HISTORY.PANES", "rows_per_shell": 4096,
                          "source_after_append_and_resize": True, "second_source_preserved": True,
                          "input_and_history_clear_retire_reader": True}), flush=True)


def exercise_height_shrink(driver):
    def state():
        return driver.execute(READ)

    driver.click("#open")
    original = wait_for(lambda: state() if state()["writable"] else None, "resize fixture has a local PTY")
    rows = int(driver.execute("return document.querySelector('#rows').value"))
    assert rows > 8
    driver.type("#input", r"stty -echo; printf '\033[3J\033[2J\033[H%s\033[%d;1H%s\033[%d;1H\0337%s\033[999;1H%s' "
                f"AETHER-RESIZE-ARCHIVE {rows - 4} AETHER-RESIZE-LIVE {rows - 3} "
                r"AETHER-RESIZE-DRAFT AETHER-RESIZE-END; IFS= read -r pause; "
                r"printf '\0338\033[J%s' AETHER-RESIZE-REPAINT; IFS= read -r hold")
    driver.click("#send")

    def visible():
        driver.click("#copy-visible")
        return state()["dump"]

    def resize(height):
        driver.clear("#rows")
        driver.type("#rows", str(height))
        driver.click("#resize")
        wait_for(lambda: f" × {height} " in state()["cursor"], "native WebKit accepted the resized viewport")

    def initial_witnesses():
        text = visible()
        return all(marker in text for marker in ("AETHER-RESIZE-ARCHIVE", "AETHER-RESIZE-LIVE",
                                                  "AETHER-RESIZE-DRAFT", "AETHER-RESIZE-END"))

    wait_for(initial_witnesses, "all resize witnesses were visible before the shrink")
    resize(8)
    assert state()["current_tab"] == original["current_tab"]
    live = visible()
    assert "AETHER-RESIZE-LIVE" in live and "AETHER-RESIZE-ARCHIVE" not in live
    driver.click("#history-refresh")
    wait_for(lambda: "AETHER-RESIZE-ARCHIVE" in state()["dump"], "displaced top row reached the retained history")
    driver.type("#input", "repaint")
    driver.click("#send")

    def repainted():
        text = visible()
        return text if "AETHER-RESIZE-REPAINT" in text else None

    live = wait_for(repainted, "PTY repainted from its saved cursor after the shrink")
    lines = [line.rstrip() for line in live.splitlines()]
    origin = lines.index("AETHER-RESIZE-LIVE") + 1
    assert lines[origin] == "AETHER-RESIZE-REPAINT", lines
    assert "AETHER-RESIZE-DRAFT" not in live and "AETHER-RESIZE-END" not in live
    resize(rows)
    driver.close_terminal()
    wait_for(lambda: state()["status"].startswith("Terminal closed"), "resize fixture closed")
    print(json.dumps({"native_height_shrink_keeps_live_output_and_archives_displaced_rows": True,
                      "native_height_shrink_keeps_saved_prompt_origin": True}), flush=True)


def exercise_renderer_reload(driver, owned):
    def state():
        return driver.execute(READ)

    def painted(marker):
        driver.click("#copy-visible")
        return re.search(r"(?m)^" + re.escape(marker) + r" *$", state()["dump"])

    before = owned / "renderer-reload-before.pid"
    release = owned / "renderer-reload-release"
    after = owned / "renderer-reload-after.pid"
    forbidden = owned / "renderer-reload-unsent"
    driver.click("#open")
    original = wait_for(lambda: (view := state())["writable"] and view["current_tab"],
                        "reload fixture did not open a terminal")
    command = (f'printf "%s" "$$" > {shlex.quote(str(before))}; '
               "printf 'AETHER-RENDERER-BEFORE\\n'; "
               f'while test ! -f {shlex.quote(str(release))}; do sleep 0.05; done; '
               f'printf "%s" "$$" > {shlex.quote(str(after))}; '
               "printf 'AETHER-RENDERER-AFTER\\n'")
    driver.type("#input", command)
    driver.click("#send")
    wait_for(lambda: before.is_file() and painted("AETHER-RENDERER-BEFORE"),
             "the original renderer did not display its PTY output")
    driver.type("#input", f"printf replayed > {shlex.quote(str(forbidden))}")
    assert state()["draft"]

    driver.command("POST", "/refresh", {})
    wait_for(lambda: opened_page(driver) and state()["current_tab"] is None, "new WebKit page did not load")
    release.touch()
    wait_for(lambda: after.is_file() and after.read_text().isdigit(), "detached PTY did not advance during reload")
    assert after.read_text() == before.read_text()
    driver.click("#attach")
    wait_for(lambda: state()["current_tab"] == original and painted("AETHER-RENDERER-AFTER"),
             "new renderer did not reattach to the original PTY")
    observed = state()
    assert not observed["writable"] and not observed["resize"] and not observed["draft"]
    assert not forbidden.exists()
    assert re.search(r"(?m)^AETHER-RENDERER-BEFORE *$", observed["dump"])
    driver.close_terminal()
    wait_for(lambda: state()["status"].startswith("Terminal closed"), "reload fixture did not close")
    print(json.dumps({"native_renderer_reload_keeps_same_pty": True,
                      "native_renderer_reload_recovers_detached_output_read_only": True}), flush=True)


def exercise_keyboard(driver, owned, events=False):
    flags = 26 if events else 1
    last = b"\x1b[97;1:3u" if events else b"q"
    sequence = (b"\x1b[13~\x1b[13;1:3~\x1b[97;;97u\x1b[97;1:3u"
                if events else b"\x1b[13;2u\x1b[27u\x1b[105;5uq")
    expected = f"\x1b[?{flags}u".encode() + sequence
    ready = f"\x1b[?1049h\x1b[>{flags}u\x1b[?u\x1b[2J\x1b[HAETHER-KEYBOARD-READY".encode()
    probe = owned / f"keyboard-probe-{flags}.py"
    receipt = owned / f"keyboard-bytes-{flags}"
    probe.write_text(f'''import os, select, sys, termios, tty
mode = termios.tcgetattr(0)
try:
    tty.setraw(0)
    os.write(1, {ready!r})
    seen = bytearray()
    with open(sys.argv[1], "wb", buffering=0) as output:
        while select.select([0], [], [], 10)[0]:
            data = os.read(0, 256)
            output.write(data)
            seen.extend(data)
            if not data or seen.endswith({last!r}):
                break
finally:
    os.write(1, b"\\x1b[?1049l\\r\\nAETHER-KEYBOARD-FINISHED\\r\\n")
    termios.tcsetattr(0, termios.TCSANOW, mode)
''')
    driver.click("#open")
    wait_for(lambda: driver.execute(READ)["transport"] == "channel", "keyboard fixture shell did not attach")
    driver.type("#input", f"/usr/bin/python3 {shlex.quote(str(probe))} {shlex.quote(str(receipt))}")
    driver.click("#send")

    def painted(marker):
        driver.click("#copy-visible")
        return marker in driver.execute(READ)["dump"]

    wait_for(lambda: painted("AETHER-KEYBOARD-READY"), "keyboard reporting did not reach the native canvas")
    driver.click("#reveal-cursor")
    click_visible_terminal(driver)
    wait_for(lambda: driver.execute("""
        return document.activeElement === document.querySelector('#ime-input') ||
               document.activeElement === document.querySelector('main canvas');
    """), "keyboard fixture did not focus the native input surface")
    if events:
        subprocess.run(["xdotool", "key", "F3", "a"], check=True, timeout=5)
    else:
        actions = []
        for keys in (("\ue008", "\ue007"), ("\ue00c",), ("\ue009", "i"), ("q",)):
            actions.extend({"type": "keyDown", "value": key} for key in keys)
            actions.extend({"type": "keyUp", "value": key} for key in reversed(keys))
        driver.command("POST", "/actions", {"actions": [{"type": "key", "id": "terminal-keys", "actions": actions}]})
        driver.command("DELETE", "/actions")
    wait_for(lambda: painted("AETHER-KEYBOARD-FINISHED"), "keyboard probe did not return to the shell")
    actual = receipt.read_bytes()
    assert actual == expected, (expected, actual)
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)["status"].startswith("Terminal closed"), "keyboard shell did not close")
    proof = "native_kitty_key_events" if events else "native_kitty_disambiguation"
    print(json.dumps({proof: True, "pty_bytes_verified": len(actual)}), flush=True)


SPLIT_SHORTCUT_EVIDENCE = """
window.__aetherSplitShortcutEvidence?.();
const observed = [];
function snapshot() {
  const focus = document.activeElement;
  const split = document.querySelector('#terminal-panes')?.dataset.split;
  const status = document.querySelector('#status')?.textContent ?? '';
  return {
    status: status.startsWith('Wait for the current') ? 'pending-input'
      : status.startsWith('Local shell ') ? 'local-shell' : status ? 'other' : 'empty',
    focus: focus?.id === 'ime-input' ? 'terminal-input' : focus === document.body ? 'body' : 'other',
    writable: document.querySelector('#input')?.disabled === false,
    split_enabled: document.querySelector('#split-local')?.disabled === false,
    orientation: ['right', 'bottom'].includes(split) ? split : 'other',
    tab_count: Math.min(16, document.querySelector('#local-tab-list')?.childElementCount ?? 0),
  };
}
const initial = snapshot();
let clipped = false;
function record(event) {
  if (event.key !== 'Enter' && event.code !== 'KeyD' && !/^[dD]$/.test(event.key)) return;
  if (observed.length === 12) { clipped = true; return; }
  const receipt = {kind: event.key === 'Enter' ? 'enter' : 'split-key', type: event.type,
    trusted: event.isTrusted, ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey,
    meta: event.metaKey, composing: event.isComposing || event.keyCode === 229, repeat: event.repeat,
    prevented: event.defaultPrevented, ...snapshot()};
  observed.push(receipt);
  setTimeout(() => { receipt.prevented = event.defaultPrevented; }, 0);
}
for (const kind of ['keydown', 'keyup']) window.addEventListener(kind, record, true);
window.__aetherSplitShortcutEvidence = () => {
  for (const kind of ['keydown', 'keyup']) window.removeEventListener(kind, record, true);
  return {initial, final: snapshot(), observed, clipped};
};
"""

SPLIT_SHORTCUT_EVIDENCE_FINISH = """
const finish = window.__aetherSplitShortcutEvidence;
delete window.__aetherSplitShortcutEvidence;
return finish?.() ?? null;
"""


def exercise_terminal_shell(driver, owned, family_probe=None):
    def state():
        return driver.execute(READ)

    keys = driver.keys

    def close_through_shortcut(expected):
        keys(ctrl, shift, "W")
        def outcome():
            if driver.execute("return document.querySelector('#terminal-close-review').open;"):
                return "review"
            return "closed" if expected not in state()["tabs"] else None
        if wait_for(outcome, "close shortcut neither closed the shell nor offered review") == "review":
            assert state()["current_tab"] == expected and state()["focused"] == "terminal-close-cancel"
            driver.type("#terminal-close-confirm", "\ue007")

    def session():
        shell = state()
        return shell["current_tab"] if shell["focused"] == "ime-input" and shell["writable"] else None

    def report_size(name):
        receipt = owned / name
        assert driver.execute("return document.hasFocus()"), "the X11 terminal lost focus before stty"
        driver.type("#ime-input", f"stty size > {shlex.quote(str(receipt))}\ue007")
        return wait_for(lambda: receipt.exists() and receipt.read_text().strip(), "stty did not report PTY size")

    def displayed_size():
        match = re.match(r"(\d+) × (\d+) cells", state()["cursor"])
        return f"{match[2]} {match[1]}" if match else None

    assert driver.execute("""
        return !document.querySelector('#terminal-empty').hidden
          && !document.querySelector('#terminal-history').open
          && !document.querySelector('#session-tools').open
          && document.querySelector('#terminal-panes').clientHeight > innerHeight * .65;
    """), "the terminal should dominate the initial window"
    # Bare Xvfb uses PointerRoot focus. Shrinking to 760 px strands the real
    # pointer at x=800, even when WebDriver sends keys to the active textarea.
    # Focus the owned desktop as a window manager would before starting input.
    window, = subprocess.check_output(
        ["xdotool", "search", "--onlyvisible", "--name", "^Aether$"], text=True, timeout=5).split()
    pid = int(subprocess.check_output(["xdotool", "getwindowpid", window], text=True, timeout=5))
    environment = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
    assert os.fsencode(f"XDG_STATE_HOME={owned / 'state'}") in environment, "unexpected Aether window owner"
    subprocess.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=5)
    ctrl, shift = "\ue009", "\ue008"
    driver.click("#terminal-tab")
    keys(ctrl, shift, "T")
    try:
        first = wait_for(session, "new-shell shortcut did not focus the PTY")
    except AssertionError as error:
        raise AssertionError(str(error), state()) from error
    initial = wait_for(displayed_size, "the opening shell never painted a grid")
    initial_viewport = geometry_receipt(driver, "#active-pane canvas").get("inner")
    assert initial_viewport, "could not measure starting terminal window"
    driver.command("POST", "/window/rect", {"width": 760, "height": 570})

    def requested_size():
        # Fit writes the geometry requested for this viewport to these
        # controls before the PTY resize and the held frame publication finish.
        # They can still describe the previous viewport after native window
        # resize; require the production fit projection to agree before settling.
        receipt = geometry_receipt(driver, "#active-pane canvas")
        rows, cols = receipt.get("rows"), receipt.get("cols")
        viewport = receipt.get("inner")
        measured = driver.command("POST", "/execute/async", {"args": [], "script": """
            const finish = arguments[0];
            import('./viewport.js').then(({viewportDimensions}) => {
                const viewport = document.querySelector('#active-pane .viewport');
                finish(viewport && viewportDimensions(viewport, getComputedStyle(viewport)));
            }).catch(error => finish({error: String(error)}));
        """})
        assert not (measured and measured.get("error")), measured
        if (receipt.get("fit") and rows and cols and viewport and measured
                and measured.get("rows") == rows and measured.get("cols") == cols
                and all(current < previous for current, previous in zip(viewport, initial_viewport))):
            return f"{rows} {cols}"
        return None

    last_fit = None

    def presented_fit():
        nonlocal last_fit
        target, painted = requested_size(), displayed_size()
        ready = target if target and target != initial and target == painted else None
        settled = ready if ready == last_fit else None
        last_fit = ready
        return settled

    resize_observations = []
    for attempt in range(3):
        last_fit = None
        try:
            resized = wait_for(presented_fit, "the live grid did not settle at the fitted viewport size")
        except AssertionError as error:
            raise AssertionError(str(error), {
                "initial": initial, "requested": requested_size(), "presented": displayed_size(),
                "geometry": geometry_receipt(driver, "#active-pane canvas"),
            }) from error
        reported = report_size(f"resized-size-{attempt}")
        requested_before = requested_size()
        painted = displayed_size()
        requested_after = requested_size()
        observation = {
            "initial": initial, "settled": resized, "actual_pty": reported,
            "requested_before": requested_before, "presented": painted,
            "requested_after": requested_after,
            "geometry": geometry_receipt(driver, "#active-pane canvas"),
        }
        resize_observations.append(observation)
        # Typing the witness can change the viewport fit. A new fit needs its
        # own PTY observation; a stable fit must already agree with the PTY.
        if requested_before == painted == requested_after == resized:
            assert reported == resized, observation
            break
    else:
        raise AssertionError("the viewport kept changing during the PTY size witness",
                             resize_observations)
    print(json.dumps({"native_resize_observations": resize_observations}), flush=True)

    copy_receipts = []
    copy_evidence = (family_probe[1].resolve().with_name(family_probe[1].stem + "-copy-drag.json")
                     if family_probe else owned / "copy-drag.json")

    def copy_state():
        return driver.execute("""
            const canvas = document.querySelector('#active-pane canvas');
            const rect = canvas.getBoundingClientRect();
            const viewport = canvas.closest('.viewport').getBoundingClientRect();
            const columns = Number(document.querySelector('#cols').value);
            const cell = rect.width / columns;
            const start = [Math.floor(rect.left + cell / 2), Math.floor(rect.top + 12)];
            const end = [Math.floor(rect.left + cell * 10.5), start[1]];
            const hit = point => document.elementFromPoint(...point) === canvas;
            return {
                current_tab: document.querySelector('#local-tab-list [aria-current]')?.dataset.epoch,
                cursor: document.querySelector('#cursor-status').textContent,
                start, end, hits: [hit(start), hit(end)],
                canvas: [rect.x, rect.y, rect.width, rect.height],
                first_row_visible: rect.top >= Math.max(0, viewport.top)
                    && rect.top + 24 <= Math.min(innerHeight, viewport.bottom),
                marker: Array.from(canvas.getContext('2d').getImageData(2,2,1,1).data),
                copy_enabled: !document.querySelector('#copy-selection').disabled,
                selection_rectangles: document.querySelector('#terminal-selection').childElementCount,
                events: window.copyFixturePointerEvents ?? [],
            };
        """)

    try:
        driver.type("#ime-input", "stty -echo; printf '\\033[2J\\033[H\\033[48;2;91;135;47m%s\\033[0m' AETHER_COPY; IFS= read -r clipboard_gate\ue007")
        wait_for(lambda: "cursor row 1, column 12" in state()["cursor"],
                 "copy fixture did not paint")
        driver.execute("""
            document.querySelector('#active-pane .viewport').scrollIntoView({block:'center'});
            const canvas = document.querySelector('#active-pane canvas');
            window.copyFixturePointerEvents = [];
            for (const name of ['pointerdown', 'pointermove', 'pointerup']) {
                canvas.addEventListener(name, event => {
                    if (window.copyFixturePointerEvents.length < 16)
                        window.copyFixturePointerEvents.push({
                            type: event.type, trusted: event.isTrusted, button: event.button,
                            buttons: event.buttons, x: event.clientX, y: event.clientY,
                            canvas: event.target === canvas,
                        });
                }, {capture:true});
            }
        """)

        last_copy_fit = None

        def copy_target():
            nonlocal last_copy_fit
            requested = requested_size()
            receipt = copy_state()
            painted = re.match(r"(\d+) × (\d+) cells", receipt["cursor"])
            painted = f"{painted[2]} {painted[1]}" if painted else None
            receipt.update(requested_grid=requested, painted_grid=painted)
            # scrollIntoView can change the fitted grid after the marker paints.
            # A native drag must start on the fitted, published surface; resizing
            # that surface correctly cancels a selection in production.
            fit = (requested, receipt["canvas"], receipt["start"], receipt["end"])
            ready = (requested and requested == painted
                and receipt["current_tab"] == first
                and "cursor row 1, column 12" in receipt["cursor"]
                and receipt["marker"] == [91, 135, 47, 255]
                and receipt["first_row_visible"] and all(receipt["hits"]))
            settled = ready and fit == last_copy_fit
            last_copy_fit = fit if ready else None
            return receipt if settled else None

        ready = wait_for(copy_target, "the exact copy marker has no owned visible drag target")
        copy_receipts.append(dict(phase="before_drag", state=ready,
                                  geometry=geometry_receipt(driver, "#active-pane canvas", ready["start"])))
        (x, y), (end_x, end_y) = ready["start"], ready["end"]
        driver.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "clipboard-pointer", "parameters": {"pointerType": "mouse"},
            "actions": [
                {"type": "pointerMove", "duration": 0, "x": x, "y": y},
                {"type": "pointerDown", "button": 0},
                {"type": "pointerMove", "duration": 100, "x": end_x, "y": end_y},
                {"type": "pointerUp", "button": 0},
            ],
        }]})
        wait_for(lambda: copy_state()["copy_enabled"], "terminal selection did not settle")
        selected = copy_state()
        copy_receipts.append(dict(phase="after_drag", state=selected))
        assert selected["current_tab"] == first, selected
        assert all(any(event["type"] == kind and event["trusted"] and event["canvas"]
                       for event in selected["events"]) for kind in ("pointerdown", "pointerup")), selected
        keys(ctrl, shift, "C")
        wait_for(lambda: state()["status"] == "Terminal selection copied.",
                 "copy shortcut did not write to the clipboard")
        assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=4) == b"AETHER_COPY"
    except Exception:
        with contextlib.suppress(Exception):
            copy_receipts.append(dict(phase="failure", state=copy_state(),
                geometry=geometry_receipt(driver, "#active-pane canvas")))
            subprocess.run(["import", "-window", "root", str(copy_evidence.with_suffix(".png"))],
                           check=True, timeout=5)
        raise
    finally:
        copy_evidence.write_text(json.dumps(copy_receipts, indent=2) + "\n")
        print(json.dumps({"native_copy_drag_receipts": copy_receipts}), flush=True)
    optional_tab_evidence(driver, SPLIT_SHORTCUT_EVIDENCE)
    try:
        keys("\ue007")
        keys(ctrl, shift, "D")
        second = wait_for(lambda: (tab if (tab := session()) != first and state()["split"] == "bottom" else None),
                          "top/bottom shortcut did not open a second pane")
    except Exception:
        evidence = optional_tab_evidence(driver, SPLIT_SHORTCUT_EVIDENCE_FINISH)
        print(json.dumps({"case": "AETHER.SHELL.SPLIT_SHORTCUT_FAILURE", "evidence": evidence}), flush=True)
        raise
    finally:
        optional_tab_evidence(driver, SPLIT_SHORTCUT_EVIDENCE_FINISH)
    keys(ctrl, shift, "E")
    third = wait_for(lambda: (tab if (tab := session()) not in [None, first, second]
                             and len(state()["tabs"]) == 3 else None),
                     "left/right shortcut did not split the focused leaf")
    assert driver.execute("return document.querySelector('#terminal-panes').dataset.nested === 'true';")

    def active_bounds():
        return driver.execute("""
            const style=document.querySelector('#active-pane').style;
            return ['x','y','width','height'].map(name=>parseFloat(style.getPropertyValue('--pane-'+name)));
        """)

    original_bounds = active_bounds()
    driver.execute("""
        globalThis.__aetherLayoutKeys=[];
        document.addEventListener('keydown', event=>__aetherLayoutKeys.push({
          key:event.key,ctrl:event.ctrlKey,shift:event.shiftKey,alt:event.altKey,
          altGraph:event.getModifierState('AltGraph'),target:event.target?.id}),{capture:true,once:false});
    """)
    alt = "\ue00a"
    keys(ctrl, shift, alt, "\ue012")
    try:
        wait_for(lambda: active_bounds()[2] > original_bounds[2], "directional resize did not move the inner divider")
    except AssertionError as error:
        raise AssertionError(str(error), original_bounds, active_bounds(), state(),
                             driver.execute("return __aetherLayoutKeys.slice(-12)")) from error
    keys(ctrl, shift, alt, "\ue013")
    wait_for(lambda: active_bounds()[3] > original_bounds[3], "directional resize did not reach the outer divider")
    driver.click("#command-palette-open")
    driver.type("#command-palette-query", "Equalize pane sizes")
    driver.click("#command-palette-results button")
    wait_for(lambda: active_bounds() == original_bounds, "equalize did not restore both split ratios")
    driver.execute("document.querySelector('#ime-input').focus()")
    assert session() == third
    keys(ctrl, shift, "X")
    try:
        wait_for(lambda: active_bounds() != original_bounds and session() == third,
                 "pane swap did not move the same active PTY")
    except AssertionError as error:
        raise AssertionError(str(error), original_bounds, active_bounds(), state(),
                             driver.execute("return __aetherLayoutKeys.slice(-12)")) from error
    print(json.dumps({"native_nested_keyboard_resize_equalize_and_swap": True}), flush=True)
    close_through_shortcut(third)
    wait_for(lambda: state()["tabs"] == [first, second], "closing a nested leaf affected its sibling tabs")
    click_tab(driver, second)
    wait_for(lambda: session() == second, "the retained sibling did not regain input")
    keys(ctrl, "\ue004")
    assert session() == second, "workspace tab cycling must not switch panes within one tab"
    click_tab(driver, first)
    wait_for(lambda: session() == first, "the first pane did not regain input")
    click_tab(driver, second)
    wait_for(lambda: session() == second, "the second pane did not regain input")

    driver.type("#ime-input", "printf '%s%s\\n' AETHER_CHROME_ NEEDLE; seq 1 80\ue007")
    before_find = geometry_receipt(driver, "#active-pane canvas")
    keys(ctrl, shift, "F")
    wait_for(lambda: state()["focused"] == "history-find-query", "find shortcut did not focus the history query")
    assert driver.execute("""
        return document.querySelector('#active-pane > #terminal-history')?.open === true;
    """), "Find did not open inside the active terminal pane"
    during_find = geometry_receipt(driver, "#active-pane canvas")
    assert all(key in before_find and before_find[key] == during_find.get(key)
               for key in ("viewport", "bodyScroll", "rootScroll", "rows", "cols")), (
        "Find changed the viewport or its PTY size", before_find, during_find)
    archive_query = "AETHER_CHROME_NEEDLE"

    def archive_ready():
        # Search holds its source. Prove the owned PTY has archived the
        # marker before starting the single query, not merely echoing input.
        driver.click("#history-refresh")
        shell = state()
        return shell["current_tab"] == second and archive_query in shell["dump"].splitlines()

    wait_for(archive_ready, "the same PTY did not archive the search marker")
    driver.type("#history-find-query", archive_query + "\ue007")
    try:
        wait_for(lambda: state()["selected_history"] == archive_query, "archive search did not find PTY output")
    except AssertionError as error:
        shell = state()
        raise AssertionError(str(error), {
            "same_tab": shell["current_tab"] == second,
            "find_pending": "Searching" in shell["find_status"],
            "find_no_matches": shell["find_status"] == "No matches in retained history.",
            "marker_retained": archive_query in shell["dump"].splitlines(),
            "exact_match_selected": shell["selected_history"] == archive_query,
        }) from error
    driver.execute("document.querySelector('#history-find-query').focus({preventScroll:true});")
    keys("\ue00c")
    wait_for(lambda: session() == second, "Escape did not restore input to the original PTY")
    assert driver.execute("""
        return document.querySelector('#terminal-history-dock > #terminal-history')?.open === false;
    """), "Escape did not dismiss the in-place Find surface"
    keys(ctrl, shift, "F")
    wait_for(lambda: driver.execute("""
        const q = document.querySelector('#history-find-query');
        return document.activeElement === q && q.value === arguments[0] &&
            q.selectionStart === 0 && q.selectionEnd === q.value.length;
    """, [archive_query]), "reopening Find did not select the previous query for replacement")
    keys("\ue00c")
    wait_for(lambda: session() == second, "Escape did not restore input after reopening Find")
    assert report_size("after-find-size"), "the original PTY did not accept input after Escape"
    keys(ctrl, shift, "P")
    wait_for(lambda: state()["focused"] == "command-palette-query", "command palette did not focus its search")
    driver.type("#command-palette-query", "return one")
    keys("\ue015")
    keys("\ue007")
    wait_for(lambda: driver.execute("return !document.querySelector('#terminal-panes').dataset.nested") and
             state()["split"] == "" and session() == second, "palette did not restore a single live pane")
    close_through_shortcut(second)
    wait_for(lambda: state()["tabs"] == [first] and not state()["current_tab"], "close affected the wrong shell")
    click_tab(driver, first)
    assert report_size("survivor-size")
    if family_probe:
        # The narrow-window checks above can leave fewer than the 40 columns
        # required by the family TUI probe. Let the real fit/PTY path settle
        # before switching transports and starting any full-screen programs.
        driver.command("POST", "/window/rect", {"width": 1280, "height": 900})

        def wide_grid():
            grid = displayed_size()
            return grid and all(n >= limit for n, limit in zip(map(int, grid.split()), (20, 72)))

        wait_for(wide_grid, "the native TUI grid did not expand")
        rows, columns = map(int, report_size("tui-size").split())
        assert rows >= 10 and columns >= 40, (rows, columns)
    # Corrupt one real Channel envelope on resubscription so the existing
    # Recover control negotiates compatibility polling on the same live PTY.
    identity = owned / "v3-drag.pid"
    driver.type("#ime-input", f"printf '%s' \"$$\" > {shlex.quote(str(identity))}\ue007")
    pid, started = wait_for(lambda: identity.is_file() and identity.stat().st_size and shell_identity(identity),
                            "the compatibility fixture did not record its shell")
    assert started
    driver.execute("""
        const proto = window.__TAURI__.core.Channel.prototype;
        const original = Object.getOwnPropertyDescriptor(proto, 'onmessage');
        Object.defineProperty(proto, 'onmessage', {...original, set(handler) {
            if (!handler.length) return original.set.call(this, handler);
            let first = true;
            original.set.call(this, event => {
                if (!first) return handler(event);
                first = false;
                Object.defineProperty(proto, 'onmessage', original);
                return handler({});
            });
        }});
    """)
    driver.click("#recover")
    wait_for(lambda: "Local output stream paused" in state()["status"],
             "the injected Channel envelope was not rejected")
    driver.click("#recover")
    wait_for(lambda: state()["writable"] and state()["transport"] == "poll",
             "recovery did not enter the real v3 polling path")
    if family_probe:
        probe, report = (path.resolve() for path in family_probe)
        receipt = owned / "tui-probe-exit"
        invocation = shlex.join(["/usr/bin/python3", str(probe), "--host", "aether", "--output", str(report)])
        driver.type("#input", f"{invocation}; printf '%s' \"$?\" > {shlex.quote(str(receipt))}")
        driver.click("#send")
        code = wait_for(lambda: receipt.exists() and receipt.read_text(), "the TUI probe did not exit", timeout=240)
        assert report.is_file(), ("missing TUI report", code, state()["dump"][-1024:])
        evidence = json.loads(report.read_text())
        print(json.dumps(evidence, ensure_ascii=False), flush=True)
        assert code == "0" and evidence["host"] == "aether", evidence
        assert {case["app"] for case in evidence["cases"] if case["status"] == "passed"} == {
            "vim", "nvim", "less", "less-X", "htop", "tmux"}
    alternate_screen_drag(driver, owned, [32, 78, 116, 255], pid, "poll")
    assert birth(pid) == started, "recovering v3 output changed the owned shell"
    print(json.dumps({"native_terminal_shell": True, "fit_updates_real_pty": True,
                      "keyboard_palette_history_and_split": True, "copy_shortcut_updates_native_clipboard": True}), flush=True)


def exercise_restart(driver, owned, binary, integrated=False):
    def state():
        return driver.execute(READ)

    def chat_prompt():
        return driver.execute("""
            return document.querySelector('#active-pane').dataset.chatSurface === 'prompt' &&
                   !document.querySelector('#workflows').disabled;
        """)

    driver.click("#open")
    wait_for(lambda: state()["writable"] and len(state()["tabs"]) == 1, "restart fixture's first shell did not open")
    first = state()["current_tab"]
    first_before = write_from_current_tab(driver, owned / "before-restart-a.pid")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "first restart fixture write is pending")
    forbidden = owned / "restart-must-not-run"
    driver.type("#input", f"printf replayed > {shlex.quote(str(forbidden))}")
    # At high display scales the session inspector covers the pane menu.
    # Close it through the toolbar and keep the unsent draft in this tab.
    if driver.execute("return !!document.querySelector('#session-tools.session-overlay[open]');"):
        driver.click("#show-session-tools")
        assert "replayed" in state()["draft"]
    driver.click("#new-jsh-tab" if integrated else "#new-local-tab")
    wait_for(lambda: state()["writable"] and len(state()["tabs"]) == 2, "restart fixture's second shell did not open")
    second = state()["current_tab"]
    second_before = write_from_current_tab(driver, owned / "before-restart-b.pid")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "second restart fixture write is pending")
    if integrated:
        driver.click("#terminal-chat-toggle")
        wait_for(chat_prompt, "the new jsh tab did not offer Terminal Chat and workflows")
    driver.click("#split-local")
    wait_for(lambda: state()["split"] == "right" and state()["peer_geometry"] == "80x24", "restart fixture split was not visible")
    # X11 and Wayland use separate profiles. Each has to set its own
    # nondefault share, not inherit an earlier test's chosen balance.
    saved_share = 61
    set_split_balance_with_keys(driver, "#peer-pane", "#active-pane", saved_share)
    after_keys = state()
    assert after_keys["current_tab"] == second and after_keys["writable"]
    assert after_keys["draft"] == "" and after_keys["peer_geometry"] == "80x24"
    click_tab(driver, first)
    assert "replayed" in state()["draft"]

    driver.close()
    for identity in (first_before, second_before):
        wait_for(lambda: birth(identity[0]) != identity[1], "previous desktop survived shutdown with an owned shell")
    driver.open(binary)
    wait_for(lambda: opened_page(driver), "embedded page did not load after restarting Aether")
    wait_for(lambda: state()["restore_layout"], "saved shell layout unavailable after restarting Aether")
    assert not state()["writable"] and not state()["tabs"], "restart started a shell before the restore action"
    driver.click("#restore-local-layout")
    wait_for(lambda: state()["status"] == "Opened two fresh shells in the saved layout.", "layout restore did not finish")
    restored = state()
    first, second = restored["tabs"]
    assert restored["writable"] and restored["current_tab"] == first, "saved active position was lost"
    assert driver.execute("return !document.querySelector('#command').hidden;"), "the plain tab inherited Terminal Chat"
    wait_for(lambda: state()["split"] == "left" and state()["peer_geometry"] == "80x24", "saved split layout was lost")
    balance = split_balance(driver, "#active-pane", "#peer-pane")
    assert balance["share"] == saved_share and abs(balance["geometry"] - saved_share) < 1, balance
    assert restored["draft"] == "" and not forbidden.exists(), "old command draft survived restart"
    first_after = write_from_current_tab(driver, owned / "after-restart-a.pid")
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "first restored shell write is pending")
    click_tab(driver, second)
    assert state()["draft"] == ""
    if integrated:
        wait_for(chat_prompt, "restore lost the jsh prompt or its Terminal Chat preference")
        receipt = owned / "after-restart-b.pid"
        driver.type("#ime-input", "printf '%s' \"$$\" > " + shlex.quote(str(receipt)) + "\ue007")
        wait_for(lambda: receipt.is_file() and receipt.read_text().isdigit(), "the restored live jsh did not receive input")
        second_after = shell_identity(receipt)
    else:
        second_after = write_from_current_tab(driver, owned / "after-restart-b.pid")
    assert len({first_before, second_before, first_after, second_after}) == 4, "restore reused an old shell identity"
    wait_for(lambda: state()["writable"] and state()["draft"] == "", "second restored shell write is pending")
    driver.close_terminal()
    wait_for(lambda: birth(second_after[0]) != second_after[1], "restored second shell was not reaped")
    click_tab(driver, first)
    driver.close_terminal()
    wait_for(lambda: birth(first_after[0]) != first_after[1], "restored first shell was not reaped")
    assert not forbidden.exists()
    result = {"native_restart_restores_tab_count_and_active_position": True,
              "native_restart_restores_split_panes": True,
              "native_restart_restores_measured_split_balance": balance["share"],
              "restore_starts_fresh_pty_identities_without_replay": True}
    if integrated:
        result["native_restart_restores_jsh_terminal_chat_and_workflows"] = True
    print(json.dumps(result), flush=True)


def exercise_command_blocks(driver, owned, output_review=False, *, read_clipboard=None, data_home=None):
    # Leave room to reach the expanded card after its review controls appear.
    driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})

    def state():
        return driver.execute(READ)

    def visible(text):
        def snapshot():
            driver.click("#copy-visible")
            return text in state()["dump"].splitlines()
        return wait_for(snapshot, f"native live grid did not display {text!r}")

    def send(command):
        wait_for(lambda: state()["writable"] and driver.execute("return !document.querySelector('#workflows').disabled;"),
                 "integrated shell has not reached its input-ready prompt")
        driver.type("#input", command)
        assert driver.execute("""
            return document.querySelector('#input').value === arguments[0] &&
                !document.querySelector('#send').disabled;
        """, [command]), "shell draft changed before submission"
        driver.click("#send")
        wait_for(lambda: state()["writable"] and state()["draft"] == "", "shell command input is still pending")

    def blocks():
        return driver.execute("""
            return Array.from(document.querySelectorAll('#command-block-list details'), card => ({
              command: card.querySelector('code').textContent,
              body: card.textContent,
              output: card.querySelector('textarea')?.value ?? null,
              output_surface: Boolean(card.querySelector('[aria-label="Command output"]')),
              empty_output: Array.from(card.querySelectorAll('p')).some(p => p.textContent === 'No output.'),
              source: card.querySelector('.command-block-output-source')?.textContent ?? null,
              open: card.open,
            }));
        """)

    def refresh_for(command):
        def read():
            if driver.execute("return document.querySelector('#command-block-refresh').disabled;"):
                return None
            if reported := next((item for item in blocks() if item["command"] == command), None):
                return reported
            driver.click("#command-block-refresh")
            return None
        try:
            return wait_for(read, f"native jsh did not report a completed block for {command!r}")
        except AssertionError:
            # Capture only booleans and a bounded card count on the existing
            # failure path. Do not click, request a snapshot from the host,
            # resend the fixture command or print terminal text.
            with contextlib.suppress(Exception):
                evidence = driver.execute(f"""
                    const draft=document.querySelector('#input');
                    const refresh=document.querySelector('#command-block-refresh');
                    const panel=document.querySelector('#command-block-panel');
                    const cards=Array.from(document.querySelectorAll('#command-block-list details'));
                    return {{
                        originalTab: (document.querySelector('#local-tab-list [aria-current]')?.dataset.epoch
                            ?? null)==={json.dumps(jsh_tab)},
                        channel: document.querySelector('#health').dataset.transport==='channel',
                        writable: !draft.disabled && !document.querySelector('#send').disabled,
                        emptyDraft: draft.value==='',
                        panelOpen: !panel.hidden,
                        refreshDisabled: refresh.disabled,
                        cardCount: Math.min(cards.length, 256),
                        commandPresent: cards.some(card=>card.querySelector('code')?.textContent==={json.dumps(command)}),
                    }};
                """)
                print(json.dumps({"case": "AETHER.JSH.COMMAND_BLOCK_TIMEOUT", "observation": evidence}), flush=True)
            raise

    driver.click("#open-integrated")
    wait_for(lambda: state()["writable"] and state()["transport"] == "channel", "integrated local shell did not open")
    jsh_tab = state()["current_tab"]

    def ready_prompt():
        driver.click("#copy-visible")
        return "❯" in state()["dump"]

    wait_for(ready_prompt, "local jsh did not reach its native prompt")
    receipt = owned / "jsh.pid"
    command = f'printf "%s" "$$" > {shlex.quote(str(receipt))}; cd /tmp; printf "AETHER_%s\\n" BLOCK_ONE; false'
    send(command)
    wait_for(lambda: receipt.is_file() and receipt.stat().st_size, "jsh did not write its live PID")
    identity = shell_identity(receipt)
    visible("AETHER_BLOCK_ONE")
    driver.click("#command-block-toggle")
    first = refresh_for(command)
    assert first["output"] == "AETHER_BLOCK_ONE\n" and "Exit 1" in first["body"], first
    assert "PTY-reported OSC 133 · jsh-" in first["body"], first
    driver.click("#command-block-list details summary")
    driver.click("#command-block-list details button.command-block-copy")

    def copy_status():
        return driver.execute("""
            const status=document.querySelector('#command-block-status').textContent;
            const output=document.querySelector('#command-block-list textarea');
            if(status==='Output copied.')return 'clipboard';
            if(status.startsWith('Output selected.')&&output.selectionStart===0&&output.selectionEnd===output.value.length){
              return 'selection';
            }
            return null;
        """)

    if wait_for(copy_status, "native block output copy did not select only captured text") == "clipboard":
        expected_output = first["output"].encode()
        if read_clipboard is not None:
            try:
                wait_for(lambda: read_clipboard() == expected_output,
                         "Wayland clipboard did not receive the completed block text")
            except AssertionError as error:
                raise AssertionError((expected_output, read_clipboard())) from error
        elif shutil.which("xclip"):
            assert subprocess.check_output(["xclip", "-selection", "clipboard", "-o"], timeout=2) == expected_output
    driver.click("#command-block-return")
    assert state()["focused"] == "ime-input"
    send("pwd")
    visible("/tmp")
    driver.click("#command-block-toggle")
    pwd = refresh_for("pwd")
    assert pwd["output"] == "/tmp\n" and "Exit 0" in pwd["body"], pwd
    assert any(item["command"] == command and item["open"] for item in blocks()), "another block collapsed the previous card"
    # Reinsert the original revision and append a shell operator before pressing
    # Enter. That suffix only parses as part of the recalled, still-editable line.
    recall = "#command-block-list details[open] .command-block-recall"
    # A completed record may arrive before the following prompt and its
    # input-ready marker. Keep the same one-shot Enter after both are ready.
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#workflows').disabled &&
            !document.querySelector('#command-block-refresh').disabled &&
            document.querySelector(arguments[0])?.disabled === false;
    """, [recall]), "the shell was not ready for command recall")
    driver.type(recall, "\ue007")
    wait_for(lambda: driver.execute("return document.querySelector('#command-block-status').textContent") ==
             "Command inserted at the shell prompt.", "command was not inserted at the live prompt")
    recalled = owned / "recalled-line"
    suffix = f"; printf recalled > {shlex.quote(str(recalled))}"
    driver.type("#ime-input", suffix + "\ue007")
    wait_for(lambda: recalled.is_file() and recalled.read_text() == "recalled",
             "the appended recall command did not run after explicit Enter")
    # The file can appear before the UI retires the preceding prompt.
    # Require the appended command's completed card and an editable prompt
    # in the same observation before writing the foreground read fixture.
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#workflows').disabled &&
            !document.querySelector('#command-block-refresh').disabled &&
            Array.from(document.querySelectorAll('#command-block-list .command-block-command'))
                .some(node => node.textContent === arguments[0]);
    """, [command + suffix]), "the recalled command did not complete and return to an editable prompt")

    # The actual live PTY receives hidden input while a command is running.
    # The input is never included in that command's OSC metadata or output.
    driver.type("#command-block-return", "\ue007")
    wait_for(lambda: state()["focused"] == "ime-input", "return action did not focus the terminal")
    secret_receipt = owned / "hidden-input"
    secret_command = ("/bin/sh -c 'stty -echo; printf \"AETHER_%s\\n\" PRIVATE_READY; "
                      "IFS= read -r input; stty echo; printf \"%s\" \"$input\" > "
                      + str(secret_receipt) + "; printf \"AETHER_%s\\n\" PRIVATE_DONE'")
    send(secret_command)
    visible("AETHER_PRIVATE_READY")
    driver.click("#command-block-toggle")
    driver.type(recall, "\ue007")
    wait_for(lambda: "Wait for the integrated shell prompt" in driver.execute(
        "return document.querySelector('#command-block-status').textContent"), "command recall reached foreground read")
    driver.click("#command-block-return")
    sentinel = "native-hidden-input"
    driver.type("#ime-input", sentinel + "\ue007")
    wait_for(lambda: secret_receipt.is_file() and secret_receipt.read_text() == sentinel,
             "the live shell did not receive the hidden input")
    driver.click("#command-block-toggle")
    private = refresh_for(secret_command)
    assert private["output"] == "AETHER_PRIVATE_READY\nAETHER_PRIVATE_DONE\n", private
    assert sentinel not in private["body"]
    print(json.dumps({"native_jsh_recall": ["editable line", "explicit Enter", "foreground input isolation"]}), flush=True)
    driver.click("#command-block-return")

    # Exercise live alternate-screen rendering and keyboard return in the same
    # integrated PTY. The fullscreen screen contents do not become a block.
    editor_file = owned / "vim-fixture.txt"
    editor_file.write_text("AETHER_NATIVE_VIM\n")
    # The Wayland fixture traces WebKit's protocol. A child Vim can probe the
    # clipboard protocol and print that trace to its retained terminal output.
    editor = f"env -u WAYLAND_DEBUG vim -Nu NONE -i NONE -n -X {shlex.quote(str(editor_file))}"
    send(editor)
    visible("AETHER_NATIVE_VIM")
    driver.type("#ime-input", "\ue00c:q!\ue007")
    wait_for(ready_prompt, "Vim did not return to the live jsh prompt")
    driver.click("#command-block-toggle")
    fullscreen = refresh_for(editor)
    assert fullscreen["empty_output"] and not fullscreen["output_surface"], fullscreen
    assert "Exit 0" in fullscreen["body"] and "AETHER_NATIVE_VIM" not in fullscreen["body"], fullscreen
    driver.click("#command-block-return")

    driver.click("#new-local-tab")
    def plain_peer():
        snapshot = state()
        tab = snapshot["current_tab"]
        if (tab and tab != jsh_tab and snapshot["writable"] and not snapshot["split"]
                and snapshot["available_tabs"] == [jsh_tab, tab]
                and snapshot["split_enabled"] and snapshot["focused"] == "ime-input"):
            return tab

    plain_tab = wait_for(plain_peer, "plain peer tab did not become ready for Split")

    def wait_for_block_split(active, side):
        # The layout changes before the passive stream has painted. Wait for
        # both tabs to be usable and the opposite canvas to be on screen.
        observed = {}

        def ready():
            view = state()
            ordered = (view["peer_x"] < view["active_x"] if side == "right"
                       else view["active_x"] < view["peer_x"])
            observed.update(active=view["current_tab"] == active, writable=view["writable"],
                            enabled=view["split_enabled"], tabs=view["available_tabs"] == [jsh_tab, plain_tab],
                            layout=view["split"] == side, ordered=ordered, painted=bool(view["peer_geometry"]))
            return all(observed.values())

        try:
            wait_for(ready, f"command blocks did not retain the writable {side} pane and its live peer")
        except AssertionError:
            # Report only the failed preconditions, never a terminal snapshot.
            missing = [key for key, value in observed.items() if not value]
            print(json.dumps({"case": "AETHER.COMMAND_BLOCK.SPLIT", "side": side, "missing": missing}), flush=True)
            raise

    driver.click("#split-local", trace_hit=True)
    wait_for_block_split(plain_tab, "right")
    driver.click("#command-block-toggle")
    wait_for(lambda: "sessions opened with jsh" in driver.execute("""
        return document.querySelector('#command-block-status').textContent;
    """), "peer inherited the integrated tab's block state")
    assert not blocks()
    click_tab(driver, jsh_tab)
    wait_for_block_split(jsh_tab, "left")
    driver.click("#command-block-toggle")
    assert refresh_for(command)["output"] == first["output"]
    wait_for_block_split(jsh_tab, "left")
    assert birth(identity[0]) == identity[1], "block view changed the live PTY"
    if output_review:
        exercise_frozen_output_review(driver, owned, send, refresh_for, blocks, command,
                                      (data_home or owned / "data") / "aether" / "exports")
        assert re.fullmatch(r"PTY bytes \[\d+, \d+\) · marker events \d+–\d+ · grid \d+×\d+",
                            first["source"] or ""), first
        driver.click("#command-block-return")
        long_line = r"head -c 17408 /dev/zero | tr '\000' Q"
        send(long_line)
        driver.click("#command-block-toggle")
        captured = refresh_for(long_line)
        assert captured["output"] == "Q" * 17408
        source = re.fullmatch(r"PTY bytes \[(\d+), (\d+)\) · marker events \d+–\d+ · grid \d+×\d+",
                              captured["source"] or "")
        assert source and int(source[2]) - int(source[1]) == 17408, captured["source"]
        print(json.dumps({"native_command_card_retains_long_line_with_pty_source": True}), flush=True)
    driver.close_terminal()
    wait_for(lambda: birth(identity[0]) != identity[1], "closed integrated shell was not reaped")
    click_tab(driver, plain_tab)
    driver.close_terminal()
    wait_for(lambda: state()["status"].startswith("Terminal closed"), "plain peer did not close")
    print(json.dumps({"native_jsh_markers_from_owned_pty": True,
                      "native_command_block_plain_output_and_status": True,
                      "native_block_return_preserves_pty_cwd_and_input": True,
                      "native_blocks_exclude_hidden_input_and_vim_screen": True,
                      "native_blocks_isolated_between_split_tabs": True}), flush=True)


def exercise_terminal_chat(driver, owned):
    driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
    toggle = "#terminal-chat-toggle"
    terminal = "#ime-input"

    def view():
        return driver.execute("""
            const pane = document.querySelector('#active-pane');
            const send = document.querySelector('#terminal-chat-send');
            const transcript = document.querySelector('#command-blocks');
            return {
              surface: pane.dataset.chatSurface,
              legacy: !document.querySelector('#command').hidden,
              send: !send.hidden && !send.disabled,
              transcript: !transcript.hidden && pane.contains(transcript),
              chrome: !document.querySelector('#terminal-chat-dock').hidden,
              cards: Array.from(transcript.querySelectorAll('#command-block-list details'), card => ({
                command: card.querySelector('code').textContent,
                body: card.textContent,
                output: card.querySelector('textarea')?.value ?? null,
                output_surface: Boolean(card.querySelector('[aria-label="Command output"]')),
                empty_output: Array.from(card.querySelectorAll('p')).some(p => p.textContent === 'No output.'),
              })),
            };
        """)

    def phase(surface):
        def observed():
            current = view()
            return current if current['surface'] == surface else None
        return wait_for(observed, f"Terminal Chat did not enter {surface}")

    def card_for(command):
        return wait_for(lambda: next((card for card in view()['cards'] if card['command'] == command), None),
                        f"Terminal Chat did not automatically show {command!r}")

    driver.click("#open-integrated")
    wait_for(lambda: not driver.execute(f"return document.querySelector('{toggle}').disabled;"),
             "the integrated terminal did not acquire a local view")
    live_input = driver.element_path(terminal)
    live_canvas = driver.element_path("#active-pane canvas")
    driver.click(toggle)
    assert phase("prompt")['transcript']
    pid = owned / "terminal-chat.pid"
    receipt = owned / "terminal-chat-send"
    prefix = f"cd {shlex.quote(str(owned))}; printf '%s' \"$$\" > {shlex.quote(str(pid))}; "
    suffix = f"printf x >> {shlex.quote(str(receipt))}; printf 'TERMINAL_CHAT_%s\\n' ONCE"
    driver.type(terminal, prefix)
    driver.click(toggle)
    assert phase('')['legacy'] and not receipt.exists()
    driver.click(toggle)
    assert not phase('prompt')['legacy']
    driver.type(terminal, suffix)
    assert not receipt.exists(), "switching presentation submitted live shell input"
    wait_for(lambda: view()['send'], "send was unavailable at the native prompt")
    driver.click("#terminal-chat-send")
    first = card_for(prefix + suffix)
    assert receipt.read_text() == "x" and first['output'] == "TERMINAL_CHAT_ONCE\n", first
    identity = shell_identity(pid)
    assert driver.element_path(terminal) == live_input
    assert driver.element_path("#active-pane canvas") == live_canvas
    driver.type(terminal, "pwd\ue007")
    assert card_for("pwd")['output'] == str(owned) + "\n"

    hidden_receipt = owned / "terminal-chat-hidden"
    hidden_command = "/bin/sh -c " + shlex.quote(
        f"stty -echo; printf 'CHAT_READ_READY\\n'; IFS= read -r reply; stty echo; printf '%s' \"$reply\" > {hidden_receipt}")
    driver.type(terminal, hidden_command + "\ue007")
    running = phase("running")
    assert running['transcript'] and not running['send'] and not running['legacy']
    driver.click(toggle)
    assert phase('')['legacy']
    driver.click(toggle)
    assert phase("running")['transcript']
    hidden = "terminal-chat-hidden-value"
    driver.type(terminal, hidden + "\ue007")
    wait_for(lambda: hidden_receipt.is_file() and hidden_receipt.read_text() == hidden,
             "foreground read did not receive the actual terminal input")
    assert hidden not in card_for(hidden_command)['body']
    assert phase("prompt")['send']

    editor_file = owned / "terminal-chat-vim.txt"
    editor_file.write_text("TERMINAL_CHAT_VIM\n")
    editor = f"vim -Nu NONE -i NONE -n -X {shlex.quote(str(editor_file))}"
    driver.type(terminal, editor + "\ue007")
    fullscreen = phase("fullscreen")
    assert not fullscreen['transcript'] and not fullscreen['chrome'] and not fullscreen['legacy']
    driver.type(terminal, "\ue00c:q!\ue007")
    assert phase("prompt")['transcript']
    editor_card = card_for(editor)
    assert editor_card["empty_output"] and not editor_card["output_surface"], editor_card
    assert "Exit 0" in editor_card["body"] and "TERMINAL_CHAT_VIM" not in editor_card["body"], editor_card
    assert birth(identity[0]) == identity[1] and receipt.read_text() == "x"
    driver.close_terminal()
    wait_for(lambda: birth(identity[0]) != identity[1], "Terminal Chat leaked the original PTY child")
    wait_for(lambda: driver.execute(
        "return document.querySelector('#status').textContent.startsWith('Terminal closed') && "
        "!document.querySelector('#open').disabled"
    ), "the close receipt did not enable a new shell")

    driver.click("#open")
    def plain_ready():
        state = driver.execute(READ)
        return (state["transport"] == "channel" and state["writable"]
                and not driver.execute(f"return document.querySelector('{toggle}').disabled;"))

    wait_for(plain_ready, "the ordinary shell did not acquire a writable Channel view")
    driver.click(toggle)
    fallback = phase("passthrough")
    assert not fallback['transcript'] and not fallback['send'] and not fallback['legacy']
    plain = owned / "terminal-chat-plain"
    driver.type(terminal, f"printf plain > {shlex.quote(str(plain))}\ue007")
    wait_for(lambda: plain.is_file() and plain.read_text() == "plain", "Chat fallback lost shell input")
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)['status'].startswith("Terminal closed"), "ordinary shell did not close")
    print(json.dumps({"native_terminal_chat_same_live_renderer_and_pty": True,
                      "native_terminal_chat_one_enter_and_automatic_cards": True,
                      "native_terminal_chat_hidden_foreground_input": True,
                      "native_terminal_chat_vim_fullscreen_and_passthrough": True}), flush=True)


def prepare_workflows(owned, env):
    config = Path(env["XDG_CONFIG_HOME"]) / "aether" / "workflows"
    override = owned / "workflow-override"
    config.mkdir(parents=True)
    override.mkdir()
    env["AETHER_WORKFLOW_DIR"] = str(override)
    command = "printf '%s\\n' '{value}-{suffix}' >> " + shlex.quote(str(owned / "workflow-result"))
    (config / "report.toml").write_text(
        'name = "Local report"\n'
        'description = "Write the report fixture"\n'
        'tags = ["native-report-fixture"]\n'
        f'command = {json.dumps(command)}\n'
        '\n[[args]]\nname = "value"\n'
        '\n[[args]]\nname = "suffix"\ndefault = "default"\n',
        encoding="utf-8",
    )
    (override / "duplicate.yaml").write_text(
        'name: Local report\ncommand: printf wrong\n', encoding="utf-8")
    (override / "additional.yaml").write_text(
        'name: YAML check\ncommand: printf yaml\n', encoding="utf-8")


def exercise_terminal_workflows(driver, owned, *, verify_bookmarks=True, search_shortcut=None):
    terminal = "#ime-input"
    receipt = owned / "workflow-result"

    def view():
        return driver.execute("""
            return {
              available: !document.querySelector('#workflows').disabled,
              open: !document.querySelector('#workflow-picker').hidden,
              rows: Array.from(document.querySelectorAll('#workflow-results button'), el => el.textContent),
              query: document.querySelector('#workflow-search').value,
              ready: document.querySelector('#workflow-results').dataset.searchReady === 'true',
              fields: !document.querySelector('#workflow-fields').hidden,
              command: document.querySelector('#workflow-command').textContent,
              defaults: Array.from(document.querySelectorAll('#workflow-args input'), el => el.value),
              message: document.querySelector('#workflow-status').textContent,
              insert: document.querySelector('#workflow-insert').textContent,
            };
        """)

    driver.click("#open-integrated")
    wait_for(lambda: view()["available"], "the integrated prompt did not enable workflows")
    original = driver.execute(READ)["current_tab"]
    driver.click("#terminal-chat-toggle")
    driver.click("#workflows")
    wait_for(lambda: view()["rows"].count("Local report") == 1 and "YAML check" in view()["rows"],
             "the workflow library did not use config precedence and the additive override")
    driver.type("#workflow-search", "native-report-fixture")
    def final_report_result():
        state = view()
        return (state["ready"] and state["query"] == "native-report-fixture"
                and state["rows"] == ["Local report"])

    wait_for(final_report_result, "workflow tag search did not settle on the final query")
    driver.type("#workflow-search", "\ue007")
    wait_for(lambda: view()["fields"], "Enter did not preview the final workflow search result")
    assert view()["defaults"] == ["", "default"] and "{value}-{suffix}" in view()["command"]
    driver.click("#workflow-insert")
    wait_for(lambda: "missing values" in view()["message"], "a required workflow value was accepted blank")
    assert not receipt.exists()

    driver.type("#workflow-args label:first-child input", "replace me")
    driver.click("#workflow-args button")
    wait_for(lambda: view()["defaults"] == ["", "default"], "reset did not restore the workflow defaults")
    driver.type("#workflow-args label:first-child input", "alpha beta\ue007")
    wait_for(lambda: not view()["open"] and
             driver.execute(READ)["status"].startswith("Workflow queued at the shell cursor."),
             "the selected workflow did not reach the live shell")
    assert not receipt.exists(), "workflow insertion executed before Enter"
    driver.type(terminal, "; printf 'edited\\n' >> " + shlex.quote(str(receipt)) + "\ue007")
    expected = "alpha beta-default\nedited\n"
    wait_for(lambda: receipt.is_file() and receipt.read_text() == expected,
             "the workflow did not stay editable in the selected jsh prompt")
    if verify_bookmarks:
        exercise_completed_block_search(driver, search_shortcut=search_shortcut)
        bookmarked = bookmark_selected_command(driver)

    wait_for(lambda: view()["available"], "workflows did not follow the next shell prompt")
    driver.click("#workflows")
    wait_for(lambda: view()["rows"][:1] == ["Local report"], "the next prompt did not open its own catalog")
    driver.click("#workflow-results li:first-child button")
    wait_for(lambda: view()["fields"], "the workflow form did not open before switching tabs")
    driver.type("#workflow-args label:first-child input", "quoted value")
    driver.click("#new-local-tab")
    peer = wait_for(lambda: (tab if (tab := driver.execute(READ)["current_tab"]) != original else None),
                    "the other shell tab did not activate")
    wait_for(lambda: view()["open"] and view()["fields"] and view()["insert"] == f"Insert in shell {original}",
             "the selected workflow lost its original shell target on focus change")
    assert view()["defaults"] == ["quoted value", "default"]
    assert not driver.execute("return document.querySelector('#command-block-matches').children.length;")
    assert receipt.read_text() == expected, "changing focus executed the workflow"
    driver.type("#workflow-insert", "\ue007")
    try:
        wait_for(lambda: driver.execute(READ)["current_tab"] == original and not view()["open"] and
                 driver.execute(READ)["status"].startswith("Workflow queued at the shell cursor."),
                 "workflow was not inserted at the original terminal after switching focus")
    except AssertionError as error:
        raise AssertionError(f"{error}: {view()['message']!r}, {driver.execute(READ)['status']!r}") from error
    assert receipt.read_text() == expected, "insert executed without explicit Enter"
    driver.type(terminal, "\ue007")
    expected += "quoted value-default\n"
    wait_for(lambda: receipt.read_text() == expected, "quoted/default workflow was not inserted exactly once")
    click_tab(driver, peer)
    peer_receipt = owned / "workflow-peer-receipt"
    driver.type(terminal, "\ue007")
    driver.type(terminal, f"printf peer > {shlex.quote(str(peer_receipt))}\ue007")
    wait_for(lambda: peer_receipt.is_file() and peer_receipt.read_text() == "peer", "peer shell did not process its own input")
    assert receipt.read_text() == expected, "input also reached the peer shell"
    click_tab(driver, original)
    wait_for(lambda: view()["available"], "workflows did not return with the integrated shell")
    assert not view()["open"] and receipt.read_text() == expected
    if verify_bookmarks:
        exercise_bookmark_retention(driver, bookmarked, owned / "bookmark-retention.json")
    driver.close_terminal()
    click_tab(driver, peer)
    driver.close_terminal()
    wait_for(lambda: driver.execute(READ)["status"].startswith("Terminal closed"),
             "the workflow fixture shells did not close")
    witnesses = {
        "native_workflow_shared_discovery_and_precedence": True,
        "native_workflow_required_and_default_arguments": True,
        "native_workflow_inserts_editable_text_with_explicit_enter": True,
        "native_workflow_selected_form_keeps_original_pane_across_focus_switch": True,
        "native_workflow_inserts_into_original_pane_once_and_peer_is_untouched": True,
    }
    if verify_bookmarks:
        witnesses.update(native_completed_block_search_selects_owned_command_and_output_ranges=True,
                         native_bookmark_follows_exact_owned_command_until_eviction=True)
    return witnesses


def exercise_completed_block_search(driver, *, search_shortcut=None):
    command = r"printf '\360\237\220\207 %s%s\n' alpha aetherKeyboardSuffix"
    driver.type("#ime-input", command + "\ue007")
    wait_for(lambda: driver.execute(r"""
        return Array.from(document.querySelectorAll('#command-block-list details'),
                          card => card.querySelector('textarea')?.value).includes('🐇 alphaaetherKeyboardSuffix\n');
    """), "the search fixture output did not appear in a retained command card")
    driver.type("#command-block-query", "alphaaetherKeyboardSuffix\ue007")
    wait_for(lambda: driver.execute("""
        const results = document.querySelectorAll('#command-block-matches .command-block-match');
        return results.length === 1 && results[0].textContent.startsWith('Output');
    """), "retained command search did not isolate the output hit")
    driver.click("#command-block-matches .command-block-match")
    assert driver.execute(r"""
        const output = document.activeElement;
        return output.matches('#command-block-list textarea') &&
            output.value === '🐇 alphaaetherKeyboardSuffix\n' && output.selectionStart === 3 &&
            output.value.slice(output.selectionStart, output.selectionEnd) === 'alphaaetherKeyboardSuffix';
    """), "an output hit did not select the exact UTF-16 range in its retained record"
    driver.click("#command-block-query-clear")
    driver.type("#command-block-query", "aetherKeyboardSuffix\ue007")
    wait_for(lambda: driver.execute("""
        const hits = Array.from(document.querySelectorAll('#command-block-matches .command-block-match'),
                                hit => hit.textContent.split(' · ', 1)[0]);
        return hits.join(',') === 'Command,Output';
    """), "the keyboard fixture did not expose the command and output hits in order")

    def shortcut(reverse=False):
        if search_shortcut is not None:
            search_shortcut(reverse)
            return
        chord = ("\ue008", "\ue033") if reverse else ("\ue033",)
        actions = [{"type": "keyDown", "value": key} for key in chord]
        actions.extend({"type": "keyUp", "value": key} for key in reversed(chord))
        driver.command("POST", "/actions", {"actions": [{"type": "key", "id": "block-search", "actions": actions}]})
        driver.command("DELETE", "/actions")

    def command_hit(position):
        return driver.execute("""
            const selection = document.getSelection();
            const status = document.querySelector('#command-block-search-status').textContent;
            return document.activeElement.matches('#command-block-list summary, #command-block-query') &&
                selection.toString() === 'aetherKeyboardSuffix' &&
                selection.anchorNode.parentElement.matches('#command-block-list summary code') &&
                status.startsWith(arguments[0]);
        """, (position,))

    def output_hit():
        return driver.execute(r"""
            const output = Array.from(document.querySelectorAll('#command-block-list textarea')).find(node =>
                node.value === '🐇 alphaaetherKeyboardSuffix\n' && node.selectionStart === 8 &&
                node.value.slice(node.selectionStart, node.selectionEnd) === 'aetherKeyboardSuffix');
            const status = document.querySelector('#command-block-search-status').textContent;
            return !!output && document.activeElement.matches('#command-block-list textarea, #command-block-query') &&
                output.value === '🐇 alphaaetherKeyboardSuffix\n' && output.selectionStart === 8 &&
                output.value.slice(output.selectionStart, output.selectionEnd) === 'aetherKeyboardSuffix' &&
                status.startsWith('Match 2 of 2');
        """)

    driver.execute(r"""
        window.aetherNativeBlockSearchKeys=[];
        window.aetherNativeBlockSearchAbort=new AbortController();
        for(const name of ['keydown','keyup'])document.addEventListener(name,event=>{
            if(event.key==='F3'||event.code==='F3'||event.key==='Shift')
                window.aetherNativeBlockSearchKeys.push({type:name,key:event.key,shift:event.shiftKey,
                    trusted:event.isTrusted,target:event.target?.tagName});
        },{capture:true,signal:window.aetherNativeBlockSearchAbort.signal});
    """)
    try:
        shortcut()
        wait_for(lambda: command_hit("Match 1 of 2"), "F3 did not move from the query to the command hit")
        shortcut()
        wait_for(output_hit, "F3 did not move from the command summary to the exact output range")
        shortcut(reverse=True)
        wait_for(lambda: command_hit("Match 1 of 2"), "Shift+F3 did not move from output back to the command")
        keys = driver.execute("""
            return window.aetherNativeBlockSearchKeys.filter(event => event.type==='keydown' && event.key==='F3');
        """)
        assert [(key["trusted"], key["shift"]) for key in keys] == [
            (True, False), (True, False), (True, True),
        ], keys
    except AssertionError:
        print("AETHER_SEARCH_SHORTCUT_FAILURE "+json.dumps(driver.execute(r"""
            const active=document.activeElement, selection=document.getSelection();
            return {keys:window.aetherNativeBlockSearchKeys,active:active?.tagName,
                selected:selection?.toString(),status:document.querySelector('#command-block-search-status').textContent};
        """)),flush=True)
        raise
    finally:
        driver.execute("window.aetherNativeBlockSearchAbort.abort();")
    print(json.dumps({"case": "AETHER.COMMAND_BLOCK_SEARCH.NATIVE_KEYS",
                      "web_driver": "webkitgtk", "key_source": "wayland-seat" if search_shortcut else "webdriver",
                      "next_command": True, "next_output": True,
                      "previous_command": True}), flush=True)
    driver.click("#command-block-query-clear")
    driver.type("#command-block-query", "%s%s\ue007")
    wait_for(lambda: driver.execute("""
        const results = document.querySelectorAll('#command-block-matches .command-block-match');
        return results.length === 1 && results[0].textContent.startsWith('Command');
    """), "retained command search did not isolate the command hit")
    driver.click("#command-block-matches .command-block-match")
    assert driver.execute("""
        const selected = document.getSelection();
        return selected.toString() === '%s%s' &&
               selected.anchorNode.parentElement.matches('#command-block-list summary code');
    """), "a command hit did not select the exact text of the shell command"


def bookmark_selected_command(driver):
    record = driver.execute("""
        const card = document.getSelection().anchorNode.parentElement.closest('details');
        return {sequence: card.dataset.sequence, revision: card.dataset.revision};
    """)
    assert re.fullmatch(r"[0-9]+", record["sequence"])
    assert re.fullmatch(r"[0-9a-f]{64}", record["revision"])
    card = f"#command-block-list details[data-sequence='{record['sequence']}'][data-revision='{record['revision']}']"
    driver.execute("document.querySelector(arguments[0]).scrollIntoView({block: 'center'});", [card + " .command-block-bookmark"])
    driver.click(card + " .command-block-bookmark")
    wait_for(lambda: driver.execute(f"return !!document.querySelector({json.dumps(card)} + '[data-bookmarked=true]');"),
             "the exact command card was not bookmarked")
    driver.click("#command-block-bookmarked")
    assert driver.execute("""
        return Array.from(document.querySelectorAll('#command-block-list details:not([hidden])'), card => card.dataset.sequence);
    """) == [record["sequence"]]
    return card


def click_bookmark_and_wait_for_activation(driver, pin):
    driver.execute("""
        const selector = arguments[0];
        window.bookmarkRetentionActivation = null;
        window.bookmarkRetentionWitness = event => {
            if (window.bookmarkRetentionActivation != null ||
                !(event.target instanceof Element) || !event.target.closest(selector)) return;
            window.bookmarkRetentionActivation = {trusted: event.isTrusted, control: 'command-block-bookmark'};
        };
        document.addEventListener('click', window.bookmarkRetentionWitness, true);
    """, [pin])
    try:
        driver.click(pin)
        return wait_for(
            lambda: driver.execute("return window.bookmarkRetentionActivation;"),
            "no native click was observed on the bookmarked command control",
        )
    finally:
        with contextlib.suppress(OSError, ProtocolError):
            driver.execute("""
                document.removeEventListener('click', window.bookmarkRetentionWitness, true);
                delete window.bookmarkRetentionWitness;
            """)


def exercise_bookmark_retention(driver, card, evidence=None):
    def bookmarked():
        return driver.execute(f"return !!document.querySelector({json.dumps(card)} + '[data-bookmarked=true]');")

    def empty():
        return driver.execute("return !document.querySelector('#command-block-no-bookmarks').hidden;")

    def card_state():
        return driver.execute("""
            const card = document.querySelector(%s);
            const filter = document.querySelector('#command-block-bookmarked');
            const pin = card?.querySelector('.command-block-bookmark');
            const rect = pin?.getBoundingClientRect();
            const centerX = rect && rect.left + rect.width / 2;
            const centerY = rect && rect.top + rect.height / 2;
            return {
              present: Boolean(card), hidden: card?.hidden ?? null, open: card?.open ?? null,
              revision: card?.dataset.revision ?? null,
              filter: filter.getAttribute('aria-pressed'),
              bookmarked: card?.dataset.bookmarked ?? null,
              pinDisabled: pin?.disabled ?? null,
              refreshDisabled: document.querySelector('#command-block-refresh').disabled,
              status: document.querySelector('#command-block-status').textContent,
              activation: window.bookmarkRetentionActivation ?? null,
              pinWidth: rect?.width ?? null, pinHeight: rect?.height ?? null,
              pinInViewport: Boolean(rect && centerX >= 0 && centerY >= 0 &&
                  centerX < innerWidth && centerY < innerHeight),
              pinHit: Boolean(pin && rect && pin.contains(document.elementFromPoint(centerX, centerY))),
            };
        """ % json.dumps(card))

    wait_for(bookmarked, "switching tabs lost the original command bookmark")
    filter_button = "#command-block-bookmarked"
    pin = card + " .command-block-bookmark"
    receipts = []
    try:
        if card_state()["filter"] != "true":
            driver.click(filter_button)
        wait_for(lambda: card_state()["filter"] == "true", "the bookmarked command filter did not activate")
        if not card_state()["open"]:
            driver.click(card + " summary")
        wait_for(lambda: card_state()["open"], "the original bookmark card did not expand")
        driver.execute("document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'});",
                       [pin])

        def ready_to_remove():
            current = card_state()
            return current if (current["present"] and not current["hidden"] and current["open"]
                and current["filter"] == "true" and current["bookmarked"] == "true"
                and not current["pinDisabled"] and not current["refreshDisabled"]
                and current["pinInViewport"] and current["pinHit"]) else None

        ready = wait_for(ready_to_remove, "the original bookmark has no ready visible removal control")
        receipts.append(dict(phase="before_remove", state=ready))
        activation = click_bookmark_and_wait_for_activation(driver, pin)
        assert activation == {"trusted": True, "control": "command-block-bookmark"}, card_state()
        receipts.append(dict(phase="after_remove_click", state=card_state()))
        wait_for(empty, "removing the bookmark left the record in the filtered list")
        removed = card_state()
        assert removed["bookmarked"] == "false" and removed["hidden"] and removed["filter"] == "true", removed
        receipts.append(dict(phase="removed", state=removed))
    except (AssertionError, ProtocolError):
        with contextlib.suppress(Exception):
            receipts.append(dict(phase="remove_failure", state=card_state()))
            if evidence is not None:
                subprocess.run(["import", "-window", "root", str(evidence.with_suffix(".png"))],
                               check=True, timeout=5)
        raise
    finally:
        if evidence is not None:
            evidence.write_text(json.dumps(receipts, indent=2) + "\n")
        print(json.dumps({"bookmark_retention_remove_receipts": receipts}), flush=True)
    driver.click(filter_button)
    try:
        state = wait_for(
            lambda: (s if (s := card_state())["filter"] == "false" and s["present"]
                     and not s["hidden"] else None),
            "the original card did not return after clearing the filter",
        )
        if not state["open"]:
            driver.click(card + " summary")
            wait_for(lambda: card_state()["open"], "the original card did not expand")
        # Scrolling the document alone can leave the button clipped inside
        # the transcript's own scrolling region after the filter changes.
        driver.execute("document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'});",
                       [pin])
        wait_for(lambda: card_state()["pinHit"], "the bookmark is covered after clearing the filter")
        driver.click(pin)
    except (AssertionError, ProtocolError) as error:
        raise AssertionError(f"could not click the original bookmark again: {card_state()}") from error
    wait_for(bookmarked, "the original record could not be bookmarked again")
    driver.click(filter_button)
    for index in range(64):
        command = f"echo E{index}"
        driver.type("#ime-input", command + "\ue007")
        wait_for(lambda: driver.execute(f"""
            return Array.from(document.querySelectorAll('#command-block-list details summary code'))
                .some(command => command.textContent === {json.dumps(command)});
        """), "the replacement command did not reach the retained transcript")
    wait_for(empty, "evicting the command did not clear the filtered list")
    assert not driver.execute(f"return !!document.querySelector({json.dumps(card)});")


def exercise_frozen_output_review(driver, owned, send, refresh_for, blocks, before, private_exports):
    def select_revision(field, command):
        selector = f"#command-review-{field}"
        choice = driver.execute(f"""
            const id=Array.from(document.querySelectorAll('#command-block-list details'))
                .find(card=>card.querySelector('code').textContent==={json.dumps(command)})?.dataset.sequence;
            const select=document.querySelector({json.dumps(selector)});
            const index=Array.from(select.options).findIndex(option=>option.textContent.startsWith('#'+id+' · '));
            return index<0 ? null : {{ index, revision:select.options[index].value, selected:index===select.selectedIndex }};
        """)
        assert choice and re.fullmatch(r"[0-9a-f]{64}", choice["revision"])
        if not choice["selected"]:
            driver.type(selector, "\ue011" + "\ue015" * choice["index"])
        wait_for(lambda: driver.execute(f"return document.querySelector({json.dumps(selector)}).value;") ==
                 choice["revision"], f"{field} output revision was not selected")
        return choice["revision"]

    before_revision = select_revision("before", before)
    after_revision = select_revision("after", "pwd")
    driver.click("#command-review-compare")

    def current():
        return driver.execute("""
            const view=document.querySelector('#command-review');
            return !view.hidden && {id:view.dataset.reviewId,
                diff:view.querySelector('#command-review-diff').textContent};
        """)

    frozen = wait_for(current, "frozen output comparison did not render")
    assert "-AETHER_BLOCK_ONE\n+/tmp\n" in frozen["diff"], frozen
    driver.click("#command-record-export > summary")
    # Temporary paths can extend past the label's excerpt. Identify the two
    # records by their exact review revisions, including after filtering.
    def option(revision):
        return f'#command-record-export-options input[data-revision="{revision}"]'

    driver.click(option(after_revision))
    driver.type("#command-record-filter", "block_one; false")
    wait_for(lambda: driver.execute("""
        const prior=document.querySelector(arguments[0]), selected=document.querySelector(arguments[1]);
        return prior?.closest('label:not([hidden])')?.querySelector('mark')?.textContent==='BLOCK_ONE; false' &&
            selected?.checked && !!selected.closest('label:not([hidden])');
    """, [option(before_revision), option(after_revision)]), "filter lost the long command or checked record")
    # The editable recall above ran the same prefix with an appended command.
    # Select both hits, then switch back to just the original for export.
    driver.click("#command-record-matches")
    assert driver.execute("""
        const checked=document.querySelectorAll('#command-record-export-options input:checked');
        return checked.length===3 && document.querySelector('#command-record-matches').checked &&
            document.querySelector(arguments[0]).checked && document.querySelector(arguments[1]).checked;
    """, [option(before_revision), option(after_revision)]), "expected the original, its recall and pwd"
    driver.click("#command-record-matches")
    assert driver.execute("""
        const checked=document.querySelectorAll('#command-record-export-options input:checked');
        return checked.length===1 && checked[0]===document.querySelector(arguments[0]);
    """, [option(after_revision)]), "clearing matches lost the selection outside the results"
    driver.click(option(before_revision))
    assert driver.execute("return document.querySelector('#command-record-matches').indeterminate;")
    driver.click("#command-record-filter-clear")
    assert driver.execute("""
        const checked=Array.from(document.querySelectorAll('#command-record-export-options input:checked'));
        return !document.querySelector('#command-record-filter').value &&
            checked.length===2 && checked.every(input=>arguments[0].includes(input.dataset.revision));
    """, [[before_revision, after_revision]])
    for extension, button in (("md", "markdown"), ("json", "json")):
        driver.click("#command-record-export-" + button)
        evidence = wait_for(lambda: next(private_exports.glob("aether-commands-*." + extension), None),
                            f"native selected records {extension} export did not appear")
        wait_for(lambda: "Exported 2 commands" in driver.execute(
            "return document.querySelector('#command-record-export-status').textContent"), "native export receipt did not render")
        assert evidence.stat().st_mode & 0o777 == 0o600
        content = evidence.read_text()
        if extension == "json":
            exported = json.loads(content)
            assert exported["schema"] == "aether.command-records.v1"
            assert [record["revision"] for record in exported["records"]] == [before_revision, after_revision]
        else:
            assert content.index(before_revision) < content.index(after_revision)
            assert content.count("PTY bytes `[") == 2
    driver.click("#command-record-export > summary")
    for index in range(64):
        replacement = f"echo REVIEW_REPLACEMENT_{index}"
        send(replacement)
        refresh_for(replacement)
        if index == 7:
            assert {before, "pwd"}.issubset(record["command"] for record in blocks()), \
                "in-memory review records were limited to the checkpoint size"
    assert len(blocks()) == 64, "unexpected live retention limit for small records"
    assert not any(record["command"] in (before, "pwd") for record in blocks()), "old records were not evicted"
    assert current() == frozen, "live updates changed the frozen comparison"
    assert driver.execute("""
        const selected=Array.from(document.querySelectorAll('#command-record-export-options input:checked'));
        return selected.length===2 && selected.every(item=>item.parentElement.textContent.includes('no longer retained')) &&
            document.querySelector('#command-record-export-json').disabled;
    """), "retired command survived as an exportable selection"

    driver.click("#command-record-export > summary")
    driver.type("#command-record-filter", "review_replacement_6")
    driver.click("#command-record-matches")
    assert driver.execute("""
        return document.querySelectorAll('#command-record-export-options input:checked').length===7 &&
            document.querySelector('#command-record-export-json').disabled;
    """), "selecting five new matches silently discarded the two retired choices"
    driver.click("#command-record-uncheck-retired")
    assert driver.execute("""
        const labels=Array.from(document.querySelectorAll('#command-record-export-options input:checked'),
            input=>input.parentElement.textContent);
        return labels.length===5 && labels.every(label=>/REVIEW_REPLACEMENT_6[0-3]?$/.test(label)) &&
            !document.querySelector('#command-record-export-json').disabled;
    """), "unchecking retired commands lost retained matches"
    driver.click("#command-record-matches")
    assert not driver.execute("return !!document.querySelector('#command-record-export-options input:checked');")
    driver.click("#command-record-filter-clear")
    driver.click("#command-record-export > summary")
    assert current() == frozen, "changing the selection modified the frozen comparison"

    for extension, button in (("md", "markdown"), ("json", "json")):
        driver.click("#command-review-" + button)
        name = f"aether-output-{frozen['id']}.{extension}"

        def downloaded():
            return next((path for path in (owned / name, owned / "Downloads" / name)
                         if path.is_file() and path.stat().st_size), None)

        evidence = wait_for(downloaded, f"native WebKit did not save {name}")
        content = evidence.read_text()
        if extension == "json":
            exported = json.loads(content)
            assert exported["schema"] == "aether.command-output-review.v1"
            assert exported["review"]["reviewId"] == frozen["id"]
            assert exported["review"]["comparison"] == frozen["diff"]
            assert exported["before"]["revision"] == before_revision
            assert exported["after"]["revision"] == after_revision
            assert exported["before"]["output"] == {"kind": "text", "text": "AETHER_BLOCK_ONE\n"}
            assert exported["after"]["output"] == {"kind": "text", "text": "/tmp\n"}
            previous, latest = (exported[side]["output_source"] for side in ("before", "after"))
            for side, source in (("before", previous), ("after", latest)):
                assert 0 < int(source["start_event"]) < int(source["end_event"]), source
                assert int(source["byte_end"]) - int(source["byte_start"]) >= len(
                    exported[side]["output"]["text"].encode()
                ), source
                assert all(value > 0 for size in ("start_size", "end_size") for value in source[size])
            assert int(previous["byte_end"]) < int(latest["byte_start"])
            assert int(previous["end_event"]) < int(latest["start_event"])
        else:
            assert content.startswith("# Frozen command output review\n")
            assert before_revision in content and after_revision in content
            assert frozen["diff"] in content
            assert content.count("PTY bytes `[") == 2
        assert "REVIEW_REPLACEMENT" not in content
    print(json.dumps({"native_output_review_exact_owned_records": True,
                      "native_filtered_selection_preserves_other_choices_and_unchecks_retired": True,
                      "native_output_review_stays_frozen_after_retention_eviction": True,
                      "native_output_review_preserves_pty_ranges_markers_and_geometry": True,
                      "native_output_review_downloads_markdown_and_json": True,
                      "native_selected_export_saves_only_exact_records_and_blocks_evicted_selection": True}), flush=True)


def stop_driver(child):
    # The driver launches the browser in this private process group.
    with contextlib.suppress(ProcessLookupError):
        os.killpg(child.pid, signal.SIGTERM)
    try:
        child.wait(timeout=4)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=4)


WORKSPACE_ID = "11111111-1111-4111-8111-111111111111"


def prepare_workspace(owned, env, launch):
    profile = owned / "profile with spaces"
    project = owned / "cli-project"
    project.mkdir()
    transcripts = {}
    for account in (profile, owned / ".codex"):
        source = account / "sessions" / "2026" / "11" / "22" / "rollout.jsonl"
        source.parent.mkdir(parents=True)
        records = [
            {"type": "session_meta", "payload": {"id": WORKSPACE_ID, "cwd": str(project)}},
            {"type": "event_msg", "payload": {"type": "user_message", "message": "Workspace fixture"}},
            {"type": "event_msg", "payload": {"type": "task_complete"}},
        ]
        source.write_text("".join(json.dumps(record) + "\n" for record in records))
        transcripts[str(account)] = source
    executable = launch / "codex"
    executable.write_text("""#!/bin/sh
set -eu
test "$1" = resume
printf '%s|%s|%s|%s\\n' "$$" "$CODEX_HOME" "$PWD" "$2" >> "$AETHER_WORKSPACE_TRACE"
printf 'WORKSPACE_READY\\n'
query_once() {
    expected=$(printf '\\033[12;%sR' "$1")
    saved=$(stty -g)
    stty raw -echo min 0 time 50
    printf '\\0337\\033[12;%sH\\033[' "$1"
    if [ "$#" -eq 2 ]; then
        while [ ! -e "$2" ]; do sleep 0.02; done
    fi
    printf '6n'
    reply=$(dd bs=1 count="${#expected}" status=none)
    stty min 0 time 2
    extra=$(dd bs=1 count=1 status=none)
    stty "$saved"
    test "$reply" = "$expected"
    test -z "$extra"
    printf '\\0338'
}
while IFS= read -r line; do
    printf '%s\\n' "$line" >> "$AETHER_WORKSPACE_INPUT"
    if [ "$line" = exit-fixture ]; then
        printf '\\033[2K\\rWORKSPACE_LAST_OUTPUT\\n'
        exit 7
    fi
    if [ "$line" = grapheme-fixture ]; then
        printf '\\033[2K\\r\\033[38;2;19;71;113m%s' 'WORKSPACE_GRAPHEMES:é|❤️|👩‍💻|x'
        while [ ! -e "$AETHER_WORKSPACE_GRAPHEME_GATE" ]; do sleep 0.02; done
        printf '%s' '́'
        continue
    fi
    if [ "$line" = query-fixture ]; then
        query_once 7
        printf '\\033[2K\\rWORKSPACE_QUERY_REPLY_OK\\n'
        continue
    fi
    if [ "$line" = legacy-query-fixture ]; then
        query_once 17
        printf '\\033[2K\\rWORKSPACE_LEGACY_REPLY_OK\\n'
        continue
    fi
    if [ "$line" = detached-query-fixture ]; then
        printf '\\033[2K\\rWORKSPACE_DETACHED_QUERY_ARMED\\n'
        query_once 300 "$AETHER_WORKSPACE_QUERY_GATE"
        printf '\\033[2K\\rWORKSPACE_DETACHED_REPLY_OK\\n'
        : > "$AETHER_WORKSPACE_QUERY_RESULT"
        continue
    fi
    if [ "$line" = paste-fixture ]; then
        saved=$(stty -g)
        stty raw -echo min 0 time 60
        printf '\\033[?2004h\\033[2K\\rWORKSPACE_PASTE_ARMED\\r\\n'
        paste=$(dd bs=1 count=22 status=none)
        stty "$saved"
        test "$paste" = "$(printf '\\033[200~left\\rright\\033[201~')"
        printf '\\033[?2004l\\033[2K\\rWORKSPACE_PASTE_OK\\n'
        continue
    fi
    printf '\\033[2K\\rWORKSPACE_REPLY:%s\\n' "$line"
done
""")
    executable.chmod(0o700)
    env.update({
        "CODEX_HOME": str(profile),
        "JTERM_WORKSPACE_STATE_DIR": str(owned / "workspace"),
        "AETHER_WORKSPACE_TRACE": str(owned / "provider-starts"),
        "AETHER_WORKSPACE_INPUT": str(owned / "provider-input"),
        "AETHER_WORKSPACE_QUERY_GATE": str(owned / "provider-query-gate"),
        "AETHER_WORKSPACE_QUERY_RESULT": str(owned / "provider-query-result"),
        "AETHER_WORKSPACE_GRAPHEME_GATE": str(owned / "provider-grapheme-gate"),
    })
    return transcripts


def exercise_workspace(driver, owned, binary, env, transcripts):
    state = Path(env["JTERM_WORKSPACE_STATE_DIR"])
    socket_file = state / "run" / "host.sock"
    log = owned / "workspace-host.log"
    with log.open("wb") as output:
        host = subprocess.Popen([binary, "--jterm-session-host"], env=env, cwd=owned,
                                stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                start_new_session=True)
    helper = None
    helper_output = bytearray()
    master = None
    identity = None
    trace = Path(env["AETHER_WORKSPACE_TRACE"])
    received = Path(env["AETHER_WORKSPACE_INPUT"])
    profile = env["CODEX_HOME"]
    saved_files = {path: path.read_bytes() for path in transcripts.values()}

    def read_state():
        return driver.execute("""
            return {
              status: document.querySelector('#workspace-status').textContent,
              writable: !document.querySelector('#workspace-input').disabled,
              choices: Array.from(document.querySelector('#workspace-conversation').options, option =>
                ({id:option.value,title:option.textContent})),
              selected: document.querySelector('#workspace-conversation').value,
              visible: !document.querySelector('#workspace-view').hidden,
              output: document.querySelector('#workspace-output').value,
            };
        """)

    def select_conversation(conversation):
        choices = read_state()["choices"]
        position = next(index for index, row in enumerate(choices, 1) if row["id"] == conversation)
        driver.click(f"#workspace-conversation option:nth-child({position})")
        assert read_state()["selected"] == conversation

    def select_fixture():
        driver.click("#agent-workspace > summary")
        wait_for(lambda: len(read_state()["choices"]) == 2, "native Workspace catalog did not show both sources")
        choices = read_state()["choices"]
        assert len({choice["id"] for choice in choices}) == 2, "both profiles collapsed into one native UUID"
        assert all(choice["title"].startswith("Workspace fixture · Profile ") for choice in choices), choices
        conversation = next(row["id"] for row in choices
                            if json.loads(row["id"].removeprefix("jterm:cli:v1:"))[2] == profile)
        select_conversation(conversation)
        return conversation

    def shows(text):
        def snapshot():
            if not read_state()["visible"]:
                return False
            driver.click("#workspace-copy-visible")
            return text in read_state()["output"].splitlines()
        wait_for(snapshot, f"Workspace Canvas did not show {text!r}")

    try:
        wait_for(lambda: socket_file.is_socket(), "the embedded Workspace host did not bind")
        conversation = select_fixture()
        assert json.loads(conversation.removeprefix("jterm:cli:v1:"))[2:] == [profile, WORKSPACE_ID]
        database = state / "workspace.sqlite3"
        with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
            assert db.execute("SELECT version FROM schema_version").fetchone()[0] == 6
            row = json.loads(db.execute("SELECT row_json FROM conversations WHERE id=?", (conversation,)).fetchone()[0])
        descriptor = {
            "row": row, "native_id": WORKSPACE_ID, "provider": "codex", "provider_home": profile,
            "source": str(transcripts[profile]), "cwd": row["cwd"], "cols": 80, "rows": 24,
        }
        master, slave = pty.openpty()
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 384, 0, 0))
            os.set_blocking(master, False)
            helper = subprocess.Popen([binary, "--jterm-session-attach", json.dumps(descriptor)],
                                      cwd=owned, env=env, stdin=slave, stdout=slave, stderr=slave,
                                      start_new_session=True)
        finally:
            os.close(slave)
        def helper_saw(text):
            try:
                helper_output.extend(os.read(master, 65536))
            except BlockingIOError:
                pass
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
            assert len(helper_output) < 1024 * 1024
            if text in helper_output:
                return True
            code = helper.poll()
            if code is not None:
                raise AssertionError(f"embedded Workspace terminal exited before {text!r}: {code}")
            return False

        wait_for(lambda: helper_saw(b"WORKSPACE_READY"), "the existing embedded terminal did not attach")
        starts = trace.read_text().splitlines()
        assert len(starts) == 1
        pid, home, cwd, native_id = starts[0].split("|")
        identity = int(pid), birth(int(pid))
        assert identity[1] and (home, cwd, native_id) == (profile, row["cwd"], WORKSPACE_ID)
        os.write(master, b"from-existing-terminal\n")
        wait_for(lambda: helper_saw(b"WORKSPACE_REPLY:from-existing-terminal"), "existing lease did not deliver input")
        os.write(master, b"legacy-query-fixture\n")
        wait_for(lambda: helper_saw(b"\x1b[12;17H\x1b[6n"), "legacy attachment did not receive the query")
        os.write(master, b"\x1b[12;17R")
        wait_for(lambda: helper_saw(b"WORKSPACE_LEGACY_REPLY_OK"), "legacy query was lost or answered twice")

        driver.click("#workspace-attach")
        wait_for(lambda: "attached to another terminal" in read_state()["status"], "Workspace host failed to reject a competing lease")
        assert not read_state()["writable"] and not read_state()["visible"]
        os.write(master, b"detached-query-fixture\n")
        wait_for(lambda: helper_saw(b"WORKSPACE_DETACHED_QUERY_ARMED"), "detached query fixture was not armed")
        wait_for(lambda: helper_saw(b"\x1b[12;300H\x1b["),
                 "the query prefix did not reach the legacy viewport before detach")
        os.write(master, b"\x1d")
        assert helper.wait(timeout=5) == 0
        assert birth(identity[0]) == identity[1]
        def detached():
            reply = workspace_command(socket_file, "Runtime", {"id": conversation})
            return reply.get("Ok", {}).get("Runtime", {}).get("snapshot", {}).get("state") == "Running"

        wait_for(detached, "the Session Host did not release the legacy attachment")
        Path(env["AETHER_WORKSPACE_QUERY_GATE"]).touch()
        wait_for(Path(env["AETHER_WORKSPACE_QUERY_RESULT"]).exists,
                 "the detached provider did not receive exactly one wide-viewport reply")

        driver.click("#workspace-attach")
        wait_for(lambda: read_state()["writable"], "native Workspace view did not adopt the host lease")
        shows("WORKSPACE_REPLY:from-existing-terminal")
        shows("WORKSPACE_DETACHED_REPLY_OK")
        driver.type("#workspace-input", "from-aether" + "\ue007")
        shows("WORKSPACE_REPLY:from-aether")
        # Intercept the prototype so offscreen glyph atlases count as well as
        # direct canvas ink. Record only our exact, bounded fixture glyphs.
        driver.execute("""
            const prototype = CanvasRenderingContext2D.prototype;
            const original = prototype.fillText;
            const expected = new Set(['e\\u0301', '❤️', '👩\\u200d💻', 'x\\u0301']);
            window.__workspaceGraphemeInk = new Set();
            window.__restoreWorkspaceGraphemeInk = () => {
                prototype.fillText = original;
                delete window.__workspaceGraphemeInk;
                delete window.__restoreWorkspaceGraphemeInk;
            };
            prototype.fillText = function(text, ...args) {
                if (expected.has(text)) window.__workspaceGraphemeInk.add(text);
                return original.call(this, text, ...args);
            };
        """)
        try:
            driver.type("#workspace-input", "grapheme-fixture" + "\ue007")
            shows("WORKSPACE_GRAPHEMES:e\u0301|❤️|👩\u200d💻|x")
            wait_for(lambda: driver.execute("""
                return ['e\\u0301', '❤️', '👩\\u200d💻'].every(
                    text => window.__workspaceGraphemeInk.has(text));
            """), "Workspace did not paint intact grapheme heads")
            # The provider now writes only a combining mark: no cursor control,
            # base-scalar rewrite, or newline can conceal a cluster-only update.
            Path(env["AETHER_WORKSPACE_GRAPHEME_GATE"]).touch()
            shows("WORKSPACE_GRAPHEMES:e\u0301|❤️|👩\u200d💻|x\u0301")
            wait_for(lambda: driver.execute("return window.__workspaceGraphemeInk.has('x\\u0301');"),
                     "Workspace did not paint the cluster-only delta")
        finally:
            driver.execute("window.__restoreWorkspaceGraphemeInk?.();")
        driver.type("#workspace-input", "query-fixture" + "\ue007")
        shows("WORKSPACE_QUERY_REPLY_OK")
        driver.type("#workspace-input", "paste-fixture" + "\ue007")
        shows("WORKSPACE_PASTE_ARMED")
        # Snapshot visible text took focus while checking the provider.
        driver.click("#workspace-input")
        driver.execute("""
            const input = document.querySelector('#workspace-input');
            const event = new Event('paste', {bubbles: true, cancelable: true});
            Object.defineProperty(event, 'clipboardData', {value: {getData: () => 'left\\r\\nright'}});
            input.dispatchEvent(event);
        """)
        assert driver.execute("return !document.querySelector('#workspace-paste-review').hidden;")
        assert driver.execute("return document.querySelector('#workspace-paste-preview').value;") == "left\nright"
        assert json.loads(driver.execute("return document.querySelector('#workspace-paste-escaped').textContent")) == "left\r\nright"
        driver.keys("\ue004")  # Tab enters the text review without sending input to the CLI.
        wait_for(lambda: driver.execute("""
            const preview = document.querySelector('#workspace-paste-preview');
            return document.activeElement === preview && preview.selectionStart === 0 &&
                preview.selectionEnd === 0 && preview.scrollTop === 0;
        """), "Workspace paste review did not start on the first line")
        driver.keys("\ue004")
        wait_for(lambda: driver.execute("return document.activeElement.id === 'workspace-paste-escaped'"),
                 "Tab did not reach the escaped original")
        driver.click("#workspace-paste-confirm")
        shows("WORKSPACE_PASTE_OK")
        driver.click("#workspace-detach")
        wait_for(lambda: "Terminal detached" in read_state()["status"], "native Workspace view did not release its lease")
        assert birth(identity[0]) == identity[1]

        driver.click("#workspace-attach")
        wait_for(lambda: read_state()["writable"], "detached Workspace did not reattach")
        shows("WORKSPACE_REPLY:from-aether")
        driver.close()
        assert birth(identity[0]) == identity[1], "closing the attached app stopped the Workspace provider"
        driver.open(binary)
        wait_for(lambda: opened_page(driver), "embedded application did not reopen")
        assert select_fixture() == conversation
        assert driver.execute("return document.querySelector('#workspace-remove').disabled;")
        other = next(row["id"] for row in read_state()["choices"] if row["id"] != conversation)
        select_conversation(other)
        driver.click("#workspace-remove")
        assert driver.execute("return document.querySelector('#workspace-remove-selection').textContent.includes('Profile ');")
        driver.click("#workspace-remove-cancel")
        assert {row["id"] for row in read_state()["choices"]} == {conversation, other}
        driver.click("#workspace-remove")
        driver.click("#workspace-remove-confirm")
        wait_for(lambda: read_state()["status"] == "Conversation removed from Workspace.",
                 "Workspace did not confirm removal of the selected source")
        assert [row["id"] for row in read_state()["choices"]] == [conversation]
        driver.click("#workspace-refresh")
        wait_for(lambda: not driver.execute("return document.querySelector('#workspace-refresh').disabled;"),
                 "the CLI catalog did not refresh after removing a source")
        assert [row["id"] for row in read_state()["choices"]] == [conversation]
        assert all(path.read_bytes() == data for path, data in saved_files.items())
        assert birth(identity[0]) == identity[1]

        # A live selection is backed by the host's runtime, so the view can
        # reattach while the provider history file is temporarily absent.
        live_transcript = transcripts[profile]
        live_transcript.unlink()
        try:
            driver.click("#workspace-refresh")
            wait_for(lambda: not driver.execute("return document.querySelector('#workspace-refresh').disabled;"),
                     "the live-only Workspace catalog did not refresh")
            assert [choice["id"] for choice in read_state()["choices"]] == [conversation]
            assert driver.execute("return document.querySelector('#workspace-remove').disabled;")
            driver.click("#workspace-attach")
            wait_for(lambda: read_state()["writable"], "live Workspace terminal required provider history")
        finally:
            live_transcript.write_bytes(saved_files[live_transcript])
        shows("WORKSPACE_REPLY:from-aether")
        driver.type("#workspace-input", "exit-fixture" + "\ue007")
        wait_for(lambda: "exited with status 7" in read_state()["status"], "native Workspace exit receipt missing")
        assert not read_state()["writable"]
        shows("WORKSPACE_LAST_OUTPUT")
        driver.click("#workspace-detach")
        wait_for(lambda: "Terminal detached" in read_state()["status"], "the completed view did not detach")
        driver.click("#workspace-attach")
        wait_for(lambda: "No live provider terminal matches this runtime epoch" in read_state()["status"],
                 "the stale live selection did not require a fresh catalog")
        assert not read_state()["visible"] and not read_state()["writable"]
        assert received.read_text().splitlines() == [
            "from-existing-terminal", "legacy-query-fixture", "detached-query-fixture",
            "from-aether", "grapheme-fixture", "query-fixture", "paste-fixture", "exit-fixture",
        ]
        assert trace.read_text().splitlines() == starts
        print(json.dumps({
            "native_workspace_shared_schema_6_catalog": True,
            "native_workspace_duplicate_uuid_preserves_source": True,
            "native_workspace_conflicting_cli_lease_refused": True,
            "native_workspace_reopens_existing_provider_pty": True,
            "native_workspace_live_selection_survives_missing_history": True,
            "native_workspace_stale_epoch_never_relaunches": True,
            "native_workspace_provider_input_and_exit_once": True,
            "native_workspace_grapheme_clusters_and_delta": True,
            "native_workspace_protocol_reply_bytes": True,
            "native_workspace_reviewed_paste_matches_exact_pty_bytes": True,
            "native_workspace_final_output_before_exit": True,
            "native_workspace_detached_host_answers_wide_viewport": True,
            "native_workspace_query_split_across_detach": True,
            "native_workspace_legacy_view_answers_without_duplicates": True,
            "native_workspace_removes_only_the_confirmed_profile": True,
        }), flush=True)
        print(json.dumps({
            "case": "PRODUCT.CLI.001.NATIVE.001",
            "backend": env["GDK_BACKEND"],
            "result": "passed",
            "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        }), flush=True)
    except Exception:
        print("Workspace fixture:", log.read_text()[-4000:], read_state(), flush=True)
        print("Workspace helper:", helper.poll() if helper is not None else None,
              bytes(helper_output[-2000:]), flush=True)
        raise
    finally:
        if helper is not None and helper.poll() is None:
            stop_driver(helper)
        if master is not None:
            os.close(master)
        if identity and birth(identity[0]) == identity[1]:
            args = Path(f"/proc/{identity[0]}/cmdline")
            if args.is_file() and os.fsencode(owned / "bin" / "codex") in args.read_bytes():
                with contextlib.suppress(ProcessLookupError):
                    os.kill(identity[0], signal.SIGTERM)
        stop_driver(host)


def interrupted(_signum, _frame):
    # Let the outer timeout take the same cleanup path as an ordinary failure.
    raise TimeoutError("native WebKit smoke interrupted")


def workspace_command(socket_file, kind, values):
    request = {"Command": {"version": 2, "command": kind if values is None else {kind: values}}}
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
        stream.settimeout(5)
        stream.connect(str(socket_file))
        stream.sendall(json.dumps(request).encode() + b"\n")
        with stream.makefile("rb") as reader:
            return json.loads(reader.readline(12 * 1024 * 1024 + 1))["Reply"]


@contextlib.contextmanager
def api_provider(env):
    requests = []
    gate = threading.Event()
    cancel_gate = threading.Event()
    first = b'{"message":{"role":"assistant","content":"First streamed segment. "},"done":false}\n'
    last = b'{"message":{"role":"assistant","content":"Final durable segment."},"done":true}\n'

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            length = int(self.headers["Content-Length"])
            if self.path != "/api/chat" or not 0 < length <= 1024 * 1024:
                self.send_error(400)
                return
            requests.append(json.loads(self.rfile.read(length)))
            release = gate if len(requests) == 1 else cancel_gate
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Content-Length", str(len(first) + len(last)))
            self.end_headers()
            try:
                self.wfile.write(first)
                self.wfile.flush()
                if release.wait(timeout=55):
                    self.wfile.write(last)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    env.update({
        "AETHER_AI_PROVIDER": "ollama",
        "AETHER_AI_BASE_URL": f"http://127.0.0.1:{server.server_port}",
        "AETHER_AI_MODEL": "isolated-aether-fixture",
        "AETHER_AI_MAX_TOKENS": "64",
    })
    try:
        yield requests, gate, cancel_gate
    finally:
        gate.set()
        cancel_gate.set()
        server.shutdown()
        server.server_close()
        worker.join(timeout=3)


def exercise_api_chat(driver, owned, binary, env, fixture):
    requests, gate, cancel_gate = fixture
    state = Path(env["JTERM_WORKSPACE_STATE_DIR"])
    with (owned / "api-host.log").open("wb") as output:
        host = subprocess.Popen([binary, "--jterm-session-host"], cwd=owned, env=env,
                                stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                start_new_session=True)
    socket_file = state / "run" / "host.sock"

    def command(kind, values):
        return workspace_command(socket_file, kind, values)

    def read():
        return driver.execute("""
            return {
              status: document.querySelector('#chat-status').textContent,
              job: document.querySelector('#chat-job-status').textContent,
              draft: document.querySelector('#chat-draft').value,
              preview: document.querySelector('#chat-preview').textContent,
              history: Array.from(document.querySelectorAll('#chat-history pre'), el=>el.textContent),
              options: Array.from(document.querySelector('#chat-select').options, el=>el.value),
              canOpen: !document.querySelector('#chat-open').disabled,
              view: !document.querySelector('#chat-view').hidden,
              canCancel: !document.querySelector('#chat-cancel').disabled,
              canSend: !document.querySelector('#chat-send').disabled,
            };
        """)

    def show_chat():
        for selector in ["#agent-workspace", "#workspace-api"]:
            if not driver.execute(f"return document.querySelector('{selector}').open;"):
                driver.click(f"{selector} > summary")
        wait_for(lambda: driver.execute("return !document.querySelector('#chat-new').disabled;"),
                 "API conversation controls did not load")

    def reopen():
        driver.click("#chat-refresh")
        def ready_to_open():
            chat = read()
            return chat["canOpen"] and conversation in chat["options"]

        wait_for(ready_to_open, "the shared API conversation was lost")
        driver.click("#chat-open")
        wait_for(lambda: read()["view"], "the shared API conversation did not reopen")

    first_draft = "first native request\nspanning two lines"
    newer_draft = "newer saved draft\nsurvives background completion"
    try:
        def host_ready():
            if host.poll() is not None:
                raise RuntimeError("the isolated API Workspace host exited")
            try:
                return "Ok" in command("CatalogPage", {"before": None, "limit": 1})
            except (OSError, KeyError, ValueError):
                return False

        wait_for(host_ready, "the API Workspace host did not bind")
        show_chat()
        driver.click("#chat-new")
        wait_for(lambda: read()["view"], "the shared API conversation was not created")
        page = command("CatalogPage", {"before": None, "limit": 32})["Ok"]["CatalogPage"]
        conversation = next(row["id"] for row in page["rows"] if row["kind"] == "Api")
        driver.type("#chat-draft", first_draft.replace("\n", "\ue007"))
        assert read()["draft"] == first_draft, repr(read()["draft"])
        driver.click("#chat-save")
        wait_for(lambda: read()["status"] == "Draft saved.", "initial draft was not committed")
        initial = command("LoadChat", {"id": conversation})["Ok"]["Chat"]["chat"]
        driver.click("#chat-send")
        wait_for(lambda: "First streamed segment." in read()["preview"], "initial API preview did not stream")
        assert len(requests) == 1 and requests[0]["stream"] is True and read()["canCancel"]
        assert requests[0]["messages"][-1]["content"] == first_draft, requests[0]["messages"]
        assert read()["draft"] == "" and not read()["canSend"]
        assert "another live view" in command("AttachApi", {
            "id": conversation, "epoch": initial["epoch"] + 1, "view": "competing-native-fixture",
        })["Err"].lower()

        driver.type("#chat-draft", newer_draft.replace("\n", "\ue007"))
        assert read()["draft"] == newer_draft, repr(read()["draft"])
        driver.click("#chat-save")
        wait_for(lambda: read()["status"] == "Draft saved.", "newer draft was not committed")
        active = command("LoadChat", {"id": conversation})["Ok"]["Chat"]["chat"]
        assert active["draft_revision"] > initial["draft_revision"]
        assert "revision conflict" in command("SetDraft", {
            "id": conversation, "expected_revision": initial["draft_revision"], "text": "STALE",
        })["Err"]
        assert "already has a request in flight" in command("BeginSubmission", {
            "id": conversation, "expected_revision": active["revision"],
            "draft_revision": active["draft_revision"], "text": newer_draft,
        })["Err"]
        assert len(requests) == 1 and not read()["canSend"]

        driver.click("#chat-detach")
        wait_for(lambda: not read()["view"] and read()["status"] == "Conversation detached.",
                 "API view detach was not acknowledged")
        reopen()
        wait_for(lambda: "First streamed segment." in read()["preview"] and read()["canCancel"],
                 "detached API execution did not reattach")
        assert read()["draft"] == newer_draft
        driver.close()
        driver.open(binary)
        wait_for(lambda: opened_page(driver), "Aether did not reopen during API streaming")
        show_chat()
        reopen()
        wait_for(lambda: "First streamed segment." in read()["preview"] and read()["canCancel"],
                 "reopened native API view did not recover the same stream")
        assert read()["draft"] == newer_draft and len(requests) == 1
        gate.set()
        answer = "First streamed segment. Final durable segment."
        wait_for(lambda: read()["history"] == [first_draft, answer], "completed API turn was not loaded from SQLite")
        assert read()["draft"] == newer_draft and len(requests) == 1 and not read()["canCancel"]
        driver.click("#chat-detach")
        wait_for(lambda: not read()["view"], "completed API conversation did not detach")
        reopen()
        assert read()["history"] == [first_draft, answer] and read()["draft"] == newer_draft
        driver.click("#chat-send")
        wait_for(lambda: len(requests) == 2 and "First streamed segment." in read()["preview"],
                 "second explicit submission did not reach the host")
        assert requests[1]["messages"][-1]["content"] == newer_draft and read()["canCancel"]
        driver.click("#chat-cancel")
        wait_for(lambda: read()["job"] == "Request cancelled." and read()["draft"] == newer_draft,
                 "cancelled API request did not restore its draft after cleanup")
        assert read()["history"] == [first_draft, answer] and len(requests) == 2
        wait_for(lambda: driver.execute("return !document.querySelector('#chat-retry').disabled"),
                 "a cancelled request was unavailable for review")
        driver.click("#chat-retry")
        wait_for(lambda: driver.execute("return document.activeElement.id === 'chat-draft'"),
                 "retry did not return focus to the recovered question")
        assert read()["draft"] == newer_draft and len(requests) == 2
        cancel_gate.set()
        driver.click("#chat-send")
        wait_for(lambda: len(requests) == 3 and read()["history"] == [first_draft, answer, newer_draft, answer],
                 "the explicit retry did not record exactly one further exchange")
        assert requests[2]["messages"][-1]["content"] == newer_draft
        print(json.dumps({
            "native_workspace_api_shared_draft_and_durable_history": True,
            "native_workspace_api_preview_survives_app_close": True,
            "native_workspace_api_single_submission_and_control_conflict": True,
            "native_workspace_api_newer_draft_survives_completion": True,
            "native_workspace_api_explicit_cancel_restores_draft": True,
            "native_workspace_api_retry_requires_explicit_send": True,
        }), flush=True)
    except Exception:
        print("API fixture:", (owned / "api-host.log").read_text()[-4000:], read())
        raise
    finally:
        gate.set()
        cancel_gate.set()
        stop_driver(host)


def prepare_native_task(owned, env, launch):
    node = shutil.which("node", path=os.defpath) or shutil.which("node")
    if node is None:
        raise RuntimeError("the native Codex fixture requires Node.js")
    # Give the fixture one interpreter in its private PATH. The native host
    # still admits the canonical interpreter and the installed system Git.
    (launch / "node").symlink_to(Path(node).resolve(strict=True))
    profile = Path(env.setdefault("CODEX_HOME", str(owned / "native-profile")))
    profile.mkdir(mode=0o700, exist_ok=True)
    profile.chmod(0o700)
    auth = profile / "auth.json"
    auth.write_text(json.dumps({
        "auth_mode": "chatgpt",
        "tokens": {"access_token": "native-fixture-placeholder", "account_id": "isolated-fixture"},
    }))
    auth.chmod(0o600)
    executable = launch / "codex"
    if executable.exists():
        executable.rename(launch / "codex-cli-fixture")
    fixture = launch / "native-codex-fixture.py"
    shutil.copyfile(Path(__file__).with_name("native-codex-fixture.py"), fixture)
    executable.write_text("""#!/usr/bin/env node
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const child=spawnSync('/usr/bin/python3',[join(__dirname,'native-codex-fixture.py'),...process.argv.slice(2)],{stdio:'inherit'});
process.exit(child.status ?? 1);
""")
    executable.chmod(0o700)
    repository = owned / "native-task-repository"
    repository.mkdir()
    git_env = {"HOME": str(owned), "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["/usr/bin/git", *args], cwd=repository, env=git_env, timeout=10, text=True)

    git("init", "--quiet")
    (repository / "tracked.txt").write_text("original native fixture baseline\n")
    git("add", "tracked.txt")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture")
    env.setdefault("JTERM_WORKSPACE_STATE_DIR", str(owned / "workspace"))
    return repository, git("rev-parse", "HEAD").strip()


def exercise_native_tools(driver, command, task, snapshot, starts_file):
    marker = "AETHER_VERIFICATION_PASSED"
    validation = "validation:" + snapshot["validation"]["run_id"]
    assert re.fullmatch(r"validation:validation-[0-9a-f-]+", validation)
    # Later indexed imports give the real validation record an older page and
    # a replaceable hit for the revision fence. They are separate evidence.
    imported = [{
        "conversation": task,
        "event_id": f"external:aether-tools-{index}",
        "revision": "r1",
        "source": "ImportedHistory",
        "message_sequence": None,
        "text": f"Imported reader fixture {index}, search term {marker}",
        "truncated": False,
    } for index in range(32)]
    assert command("IndexText", {"documents": imported}) == {"Ok": "Ack"}
    starts = starts_file.read_text().splitlines()

    def view():
        return driver.execute("""
            const record = document.querySelector('#tools-document-identity');
            return {
              status: document.querySelector('#tools-status').textContent,
              hits: Array.from(document.querySelectorAll('#tools-results button'), button=>button.dataset.eventId),
              older: !document.querySelector('#tools-more').disabled,
              scope: !document.querySelector('#tools-scope').disabled,
              opened: !document.querySelector('#tools-document').hidden,
              text: document.querySelector('#tools-document-text').textContent,
              source: document.querySelector('#tools-document-source').textContent,
              anchor: [record.dataset.conversation, record.dataset.eventId, record.dataset.revision],
            };
        """)

    driver.click("#workspace-tools > summary")
    wait_for(lambda: view()["scope"], "Tools did not recognize the current native task")
    driver.click("#tools-scope")
    driver.type("#tools-query", marker)
    driver.click("#tools-submit")
    wait_for(lambda: (page := view())["older"] and len(page["hits"]) == 30, "Tools did not open the bounded evidence index")
    assert validation not in view()["hits"]
    changed = {**imported[-1], "revision": "r2", "text": f"Updated imported record, search term {marker}"}
    assert command("IndexText", {"documents": [changed]}) == {"Ok": "Ack"}
    driver.click('#tools-results button[data-event-id="external:aether-tools-31"]')
    wait_for(lambda: "Search again" in view()["status"], "Tools opened a replaced evidence revision")
    assert not view()["opened"]

    driver.click("#tools-more")
    wait_for(lambda: validation in view()["hits"], "Tools did not page to the real native validation")
    driver.click(f'#tools-results button[data-event-id="{validation}"]')
    wait_for(lambda: (record := view())["opened"] and marker in record["text"], "actual validation evidence was not opened")
    displayed = view()
    conversation, event_id, revision = displayed["anchor"]
    assert conversation == task and event_id == validation and revision
    exact = command("ReadSearchDocument", {
        "conversation": conversation, "event_id": event_id, "revision": revision,
    })["Ok"]["SearchDocument"]["document"]
    assert displayed["source"] == "Validation evidence" and exact["source"] == "Validation"
    assert displayed["text"] == exact["text"] and "Status: Passed" in displayed["text"]
    driver.type("#tools-find", "Status: Passed")
    wait_for(lambda: driver.execute("return document.querySelector('#tools-find-status').textContent.startsWith('Match 1 of ')"),
             "Find missed the validation status in the saved record")
    line = exact["text"].split("Status: Passed", 1)[0].count("\n") + 1
    driver.type("#tools-goto-line", f"{line}:1\ue007")
    assert driver.execute("return document.querySelector('#tools-find-status').textContent") == f"Line {line}, column 1"
    assert view()["text"] == exact["text"] and view()["anchor"] == displayed["anchor"]
    driver.click("#tools-back")
    wait_for(lambda: not view()["opened"] and validation in view()["hits"], "reader did not return to the original page")
    assert not view()["text"] and not driver.execute("return document.querySelector('#tools-find').value")
    driver.click(f'#tools-results button[data-event-id="{validation}"]')
    wait_for(lambda: view()["opened"], "could not reopen the original record after local Find")
    driver.clear("#tools-query")
    wait_for(lambda: not view()["opened"] and not view()["hits"], "editing the query did not retire old evidence")
    assert starts_file.read_text().splitlines() == starts


def exercise_native_mission(driver, owned, command, reopen_task, task, snapshot, starts_file):
    def view():
        return driver.execute("""
            return {
              status: document.querySelector('#mission-status').textContent,
              plan: document.querySelector('#mission-repositories').textContent,
              goal: document.querySelector('#mission-edit-goal').value,
              evidence: document.querySelector('#mission-evidence').textContent,
              phase: document.querySelector('#mission-evidence-state').textContent,
              stale: Boolean(document.querySelector('#mission-evidence [data-check="stale"]')),
              open: !document.querySelector('#mission-open').disabled,
              create: !document.querySelector('#mission-new').disabled,
              freeze: !document.querySelector('#mission-freeze').disabled,
              expanded: document.querySelector('#workspace-mission').open,
            };
        """)

    def read():
        return command("ReadMission", {"id": mission_id})["Ok"]["Mission"]

    def show_missions():
        def expand():
            if not view()["expanded"]:
                driver.click("#workspace-mission > summary")
            return view()["expanded"]

        wait_for(expand, "Missions summary did not expand")
        try:
            wait_for(lambda: (current := view())["create"] and current["status"] in (
                "Mission catalog refreshed.", "No saved Missions."
            ), "Missions did not recognize the selected native task")
        except AssertionError:
            print("Missions fixture:", view(), flush=True)
            raise

    show_missions()
    title = "Deliver the isolated fixture"
    goal = "Observe the exact worktree and its current verification receipt."
    name = "example/aether-native-mission-fixture"
    driver.type("#mission-title", title)
    driver.type("#mission-goal", goal)
    driver.type("#mission-repository", name)
    driver.clear("#mission-target")
    # The host's strict remote ref admission keeps this proof offline while
    # still doing real local Git and task validation inspection.
    driver.type("#mission-target", "refs/heads/-offline-fixture")
    driver.click("#mission-new")
    wait_for(lambda: "Mission saved · revision 1" in view()["status"], "the Mission plan was not saved")
    saved, = command("MissionList", None)["Ok"]["Missions"]["missions"]
    mission_id = saved["id"]
    repository, = saved["repositories"]
    assert repository["path"] == snapshot["task"]["worktree_path"]
    assert repository["baseline"] == snapshot["task"]["base_commit"]
    link, = repository["tasks"]
    assert link["conversation"] == task and link["task_id"] == snapshot["task"]["id"]
    assert link["run_id"] == snapshot["incarnation"] and link["source_sequence"] >= snapshot["sequence"]
    assert snapshot["incarnation"] in view()["plan"]
    assert read()["report"] is None

    replacement = "Changed shared acceptance goal."
    changed = {**saved, "goal": replacement}
    external = command("SaveMission", {"expected_revision": 1, "mission": changed})
    assert external["Ok"]["Mission"]["mission"]["revision"] == 2
    driver.type("#mission-edit-goal", " Keep this attempted edit.")
    driver.click("#mission-save")
    wait_for(lambda: (current := view())["open"] and any(
        detail in current["status"] for detail in ("changed in another", "Saved revision reloaded")
    ), "the conflicting Mission save did not finish with reopening available")
    assert view()["goal"].endswith("Keep this attempted edit.") and read()["mission"]["goal"] == replacement
    # The conflict moves the discard action above the visible editor in the
    # scrolling toolbox. Activate the explicit discard action by keyboard.
    # The clean reopen after restart below exercises the pointer path.
    assert driver.execute("return document.querySelector('#mission-open').textContent") == "Discard edits and open selected"
    driver.type("#mission-open", "\ue007")
    wait_for(lambda: (current := view())["goal"] == replacement and "revision 2" in current["status"],
             "reopening the Mission did not load the shared acceptance goal")

    driver.click("#mission-inspect")
    wait_for(lambda: "Current inspection" in view()["phase"] and view()["stale"],
             "host did not inspect actual local worktree and stale validation evidence")
    assert "uncommitted changes" in view()["evidence"] and not view()["freeze"]
    historical = read()["report"]["repositories"][0]
    assert historical["observed"]["head"] == repository["baseline"] and historical["observed"]["dirty"]

    worktree = Path(repository["path"])
    git_env = {"HOME": str(owned), "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["/usr/bin/git", *args], cwd=worktree, env=git_env, timeout=10, text=True)

    git("add", "--", "tracked.txt")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "Mission candidate")
    candidate = git("rev-parse", "HEAD").strip()
    assert candidate != repository["baseline"]
    driver.click("#mission-inspect")
    wait_for(lambda: view()["freeze"] and candidate in view()["evidence"],
             "the host did not observe the committed fixture candidate")
    driver.click("#mission-freeze")
    wait_for(lambda: "Candidates frozen · revision 3" in view()["status"], "the observed candidate was not frozen")
    assert read()["mission"]["repositories"][0]["candidate"] == candidate
    driver.click("#mission-inspect")
    wait_for(lambda: "Current inspection" in view()["phase"] and "Commit verified" in view()["evidence"],
             "Mission candidate commit was not independently verified")
    assert view()["stale"] and "Push unverified" in view()["evidence"]
    assert len(starts_file.read_text().splitlines()) == 1

    reopen_task(task)
    show_missions()
    wait_for(lambda: view()["open"], "the saved Mission was absent after restart")
    driver.click("#mission-open")
    wait_for(lambda: "Saved observation" in view()["phase"], "Mission evidence did not reopen as historical")
    assert not view()["freeze"] and "Commit pending" in view()["evidence"] and candidate in view()["plan"]
    assert len(starts_file.read_text().splitlines()) == 1


def exercise_native_context(driver, owned, command, reopen_task, task, starts_file, repository):
    def view():
        return driver.execute("""
            return {
              contextStatus: document.querySelector('#native-context-status').textContent,
              canReloadContext: !document.querySelector('#native-context-reload').disabled,
              taskStatus: document.querySelector('#native-status').textContent,
              goal: document.querySelector('#native-context-goal').value,
              completed: document.querySelector('#native-context-completed').value,
              remaining: document.querySelector('#native-context-remaining').value,
              constraints: document.querySelector('#native-context-constraints').value,
              materials: document.querySelector('#native-context-materials').textContent,
              canEdit: !document.querySelector('#native-context-goal').disabled,
              canUse: !document.querySelector('#native-context-use').disabled,
              packet: document.querySelector('#native-context-body').textContent,
              draft: document.querySelector('#native-goal').value,
              repository: document.querySelector('#native-repository').value,
              consent: document.querySelector('#native-consent').checked,
              canStart: !document.querySelector('#native-start').disabled,
              hasApproval: Boolean(document.querySelector('#native-approvals button:not(:disabled)')),
              canInspect: !document.querySelector('#native-inspect').disabled,
            };
        """)

    def shared_context():
        return command("ReadContext", {"id": task})["Ok"]["Context"]["context"]

    def edit_shared(**fields):
        context = shared_context()
        context.update(fields)
        return command("SaveContext", {
            "id": task, "expected_revision": context["revision"], "context": context,
        })["Ok"]["Context"]["context"]

    def show_context():
        driver.click("#native-context > summary")
        wait_for(lambda: view()["canEdit"], "the selected native task context did not load")

    show_context()
    context_goal = "Review the fixture approval and pass the reviewed findings to a follow-up."
    local_fixture_secret = "sk-artificialAetherContextPacketFixture000000001"
    driver.type("#native-context-goal", context_goal)
    driver.type("#native-context-completed", "Finished the original verification.")
    driver.type("#native-context-remaining", "Check the final scope.")
    driver.type("#native-context-constraints", "Keep the current repository.")
    driver.type("#native-context-note", f"Reviewed evidence with synthetic key {local_fixture_secret}")
    driver.click("#native-context-save")
    wait_for(lambda: "saved at revision 1" in view()["contextStatus"], "authored context was not saved")
    original = shared_context()
    assert original["goal"] == context_goal and original["revision"] == 1
    assert original["materials"][0]["kind"] == "Note"
    assert local_fixture_secret not in view()["materials"] and "[REDACTED:openai-key]" in view()["materials"]
    assert local_fixture_secret not in original["materials"][0]["text"]

    reopen_task(task)
    wait_for(lambda: view()["canInspect"], "source native task did not reopen for context")
    show_context()
    assert view()["goal"] == context_goal and view()["completed"] == original["completed"]
    assert edit_shared(constraints="New constraint from a second client.")["revision"] == 2
    driver.type("#native-context-remaining", " Keep this local unsaved edit.")
    driver.click("#native-context-save")
    wait_for(lambda: "Shared context changed" in view()["contextStatus"], "stale desktop context write was accepted")
    assert view()["remaining"].endswith("Keep this local unsaved edit.")
    assert shared_context()["remaining"] == original["remaining"]
    # The conflict moves the controls in the scrolling task pane. Wait for
    # the save to release the form before activating the discard action.
    wait_for(lambda: view()["canReloadContext"], "context reload stayed busy after the conflict")
    driver.type("#native-context-reload", "\ue007")
    wait_for(lambda: (current := view())["constraints"] == "New constraint from a second client."
             and current["remaining"] == original["remaining"] and "revision 2" in current["contextStatus"],
             "explicit reload did not read the second client's saved context")
    driver.click("#native-context-preview")
    wait_for(lambda: view()["canUse"], "the host did not build a reviewed Codex handoff")
    assert context_goal in view()["packet"] and "Source materials revision: 2" in view()["packet"]
    assert edit_shared(remaining="Latest remaining work from the shared host.")["revision"] == 3
    driver.click("#native-context-use")
    wait_for(lambda: "Materials changed" in view()["contextStatus"], "changed packet opened a stale task draft")
    assert view()["draft"] == "" and view()["canInspect"]
    assert len(starts_file.read_text().splitlines()) == 1

    wait_for(lambda: view()["canReloadContext"], "the saved context reload is still busy")
    # Activate this button by keyboard to exercise it after the preview folds
    # and moves the control on screen.
    driver.type("#native-context-reload", "\ue007")
    wait_for(lambda: (current := view())["remaining"] == "Latest remaining work from the shared host."
             and "revision 3" in current["contextStatus"], "latest context revision did not reload")
    driver.click("#native-context-preview")
    wait_for(lambda: view()["canUse"], "fresh Codex handoff did not become available")
    packet = view()["packet"]
    assert context_goal in packet and "Source materials revision: 3" in packet
    assert "Latest remaining work from the shared host." in packet and "Material: Task note (Note)" in packet
    assert "[REDACTED:openai-key]" in packet and local_fixture_secret not in packet
    driver.click("#native-context-use")
    wait_for(lambda: "New task draft prepared" in view()["taskStatus"], "handoff did not open the native task composer")
    draft = view()
    assert draft["draft"] == packet and draft["repository"] == str(repository)
    assert not draft["consent"] and not draft["canStart"] and not draft["hasApproval"]
    entries = command("NativeCatalog", {"after": None, "limit": 4})["Ok"]["NativeCatalog"]["entries"]
    assert [entry["id"] for entry in entries] == [task]
    assert len(starts_file.read_text().splitlines()) == 1

    driver.clear("#native-title")
    driver.type("#native-title", "Explicit context follow-up")
    driver.click("#native-consent")
    driver.click("#native-start")
    wait_for(lambda: view()["hasApproval"], "explicit handoff draft did not start a new native task", timeout=20)
    entries = command("NativeCatalog", {"after": None, "limit": 4})["Ok"]["NativeCatalog"]["entries"]
    assert len(entries) == 2
    followup = next(entry["id"] for entry in entries if entry["id"] != task)
    original_task = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
    new_task = command("InspectNative", {"id": followup})["Ok"]["Native"]["snapshot"]
    first, second = [json.loads(line) for line in starts_file.read_text().splitlines()]
    assert first["pid"] != second["pid"] and first["thread"] != second["thread"]
    assert second["cwd"] == new_task["task"]["worktree_path"] != first["cwd"]
    assert new_task["task"]["brief"]["goal"] == packet.strip() and new_task["task"]["brief"]["validation"] is None
    last_prompt = json.loads((owned / "native-task-prompts").read_text().splitlines()[-1])
    assert last_prompt["pid"] == second["pid"] and last_prompt["brief"]["goal"] == packet.strip()
    assert original_task["task"]["status"] == "completed"
    provider_birth = birth(second["pid"])
    assert provider_birth is not None
    return followup, Path(second["cwd"]), second["pid"], provider_birth


def exercise_native_manual_acceptance(driver, command, reopen_task, followup, starts_file):
    task, worktree, pid, provider_birth = followup
    starts = starts_file.read_text().splitlines()

    def view():
        return driver.execute("""
            return {
              status: document.querySelector('#native-status').textContent,
              lifecycle: document.querySelector('#native-lifecycle').textContent,
              canFinish: !document.querySelector('#native-finish').disabled,
              canInspect: !document.querySelector('#native-inspect').disabled,
              confirmed: document.querySelector('#native-connection').hidden,
              canReview: !document.querySelector('#native-accept-reviewed').disabled,
              canAccept: !document.querySelector('#native-accept-verified').disabled,
              result: !document.querySelector('#native-result').hidden,
              diff: document.querySelector('#native-diff').textContent,
            };
        """)

    assert not view()["canReview"] and not view()["canAccept"]
    driver.click("#native-approvals button")
    wait_for(lambda: view()["canFinish"], "the no-recipe provider did not reach review")
    driver.click("#native-finish")
    wait_for(lambda: (state := view())["canInspect"] and state["lifecycle"] == "Ready for review"
             and birth(pid) != provider_birth, "the manual-review provider did not finish")
    assert not view()["canReview"]
    driver.click("#native-inspect")
    wait_for(lambda: view()["canReview"], "inspection did not enable exact human review")
    assert not view()["canAccept"] and "edited inside the native fixture worktree" in view()["diff"]

    with (worktree / "tracked.txt").open("a") as tracked:
        tracked.write("Changed after human inspection\n")
    driver.click("#native-accept-reviewed")
    wait_for(lambda: (state := view())["status"].startswith("Worktree changed after inspection")
             and not state["result"], "manual acceptance did not reject the changed worktree")
    snapshot = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
    assert snapshot["task"]["status"] == "ready_for_review" and not view()["canReview"]

    # The rejection invalidates the first inspection. Wait for the host to
    # reconfirm the task and for its temporary banner to leave the layout
    # before aiming the second click at the actual Inspect button.
    wait_for(lambda: (state := view())["confirmed"] and state["canInspect"] and not state["canReview"],
             "the rejected worktree did not return to a confirmed, inspectable state")
    driver.click("#native-inspect")
    wait_for(lambda: (state := view())["canReview"] and "Changed after human inspection" in state["diff"],
             "freshly inspected diff was not offered for human acceptance")
    driver.click("#native-accept-reviewed")
    wait_for(lambda: view()["lifecycle"] == "Completed", "explicit human acceptance was not stored")
    accepted = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
    assert accepted["incarnation"] == snapshot["incarnation"] and accepted["task"]["status"] == "completed"
    assert accepted["task"]["validation"]["status"] == "not_run" and accepted["validation"] is None
    reopen_task(task)
    wait_for(lambda: view()["lifecycle"] == "Completed", "manual acceptance did not reopen")
    assert starts_file.read_text().splitlines() == starts


def exercise_native_queue(driver, command, reopen_task, accepted_task, repository, starts_file):
    starts = starts_file.read_text().splitlines()

    def catalog():
        return command("NativeCatalog", {"after": None, "limit": 16})["Ok"]["NativeCatalog"]["entries"]

    def snapshot(task):
        return command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]

    def saved_queue():
        return command("QueueSnapshot", None)["Ok"]["Queue"]["snapshot"]

    def view():
        return driver.execute("""
            const deps=document.querySelector('#queue-dependencies');
            return {
              draft: document.querySelector('#native-draft-goal').textContent,
              status: document.querySelector('#queue-status').textContent,
              rows: Object.fromEntries(Array.from(document.querySelectorAll('#queue-entries li'),
                item=>[item.dataset.task,item.textContent])),
              editing: !deps.disabled,
              options: Array.from(deps.options,option=>option.value),
              selected: Array.from(deps.selectedOptions,option=>option.value),
              start: !document.querySelector('#queue-launch').disabled,
              confirm: !document.querySelector('#queue-confirm').disabled,
              pending: Boolean(document.querySelector('#native-approvals button:not(:disabled)')),
              create: !document.querySelector('#native-save-draft').disabled,
            };
        """)

    def new_draft(title, goal):
        previous = {entry["id"] for entry in catalog()}
        driver.click("#native-detach")
        wait_for(lambda: view()["create"], "native draft composer did not open")
        driver.type("#native-repository", str(repository))
        driver.type("#native-title", title)
        driver.type("#native-goal", goal)
        driver.click("#native-save-draft")
        wait_for(lambda: view()["draft"] == goal, "the saved draft was not attached")
        created, = {entry["id"] for entry in catalog()} - previous
        saved = snapshot(created)
        assert saved["saved_draft"] and not saved["live"] and not saved["preparing"]
        assert saved["task"]["brief"]["goal"] == goal and not view()["pending"]
        assert starts_file.read_text().splitlines() == starts
        return created

    def show_queue():
        driver.click("#workspace-queue > summary")
        wait_for(lambda: view()["editing"], "the shared queue did not open for the exact draft")

    def choose_dependency(task):
        choices = view()["options"]
        assert task in choices
        driver.type("#queue-dependencies", "\ue011" + "\ue015" * choices.index(task))
        wait_for(lambda: view()["selected"] == [task], "queue dependency selection did not settle")

    blocker = new_draft("Unstarted queue dependency", "Review the fixture approval at a later stage.")
    goal = "Review the fixture approval only after the queued dependency is accepted."
    queued = new_draft("Durable queued fixture", goal)
    show_queue()
    choose_dependency(blocker)
    driver.type("#queue-dependency-query", "no matches")
    assert view()["selected"] == [blocker]
    assert driver.execute("return !document.querySelector('#queue-dependencies').selectedOptions[0].hidden")
    driver.type("#queue-dependency-query", "\ue00c")
    driver.click("#queue-save")
    wait_for(lambda: "Waiting for accepted dependencies" in view()["rows"].get(queued, ""),
             "the host queue did not block the saved draft on its dependency")
    assert not view()["start"] and not view()["confirm"]
    driver.type("#queue-query", "missing fixture")
    wait_for(lambda: driver.execute("return !document.querySelector('#queue-current').hidden"),
             "a filtered-out active task could not be recovered")
    driver.click("#queue-current")
    assert driver.execute("return document.activeElement.getAttribute('aria-current') === 'true'")
    assert view()["selected"] == [blocker] and not view()["start"]
    first = saved_queue()
    assert first["entries"][0]["intent"]["dependencies"] == [blocker]

    other = command("QueueUpdate", {"update": {
        "expected_revision": first["revision"],
        "change": {"Upsert": {"intent": {"id": blocker, "dependencies": [], "location": {"kind": "local"}}}},
    }})["Ok"]["Queue"]["snapshot"]
    choose_dependency(accepted_task)
    driver.click("#queue-save")
    wait_for(lambda: "changed in another view" in view()["status"], "a stale queue revision overwrote another view")
    assert view()["selected"] == [accepted_task] and saved_queue()["revision"] == other["revision"]
    assert starts_file.read_text().splitlines() == starts

    reopen_task(queued)
    wait_for(lambda: view()["draft"] == goal, "the exact unstarted draft did not persist")
    show_queue()
    assert view()["selected"] == [blocker]
    choose_dependency(accepted_task)
    driver.click("#queue-save")
    wait_for(lambda: (state := view())["confirm"]
             and "Ready to start explicitly" in state["rows"].get(queued, ""),
             "accepted predecessor did not make the draft ready")
    before = snapshot(queued)
    assert before["saved_draft"] and not before["live"] and not view()["start"]
    assert starts_file.read_text().splitlines() == starts
    driver.click("#queue-confirm")
    driver.click("#queue-launch")
    wait_for(lambda: view()["pending"], "explicit queued launch did not reach the scoped provider", timeout=20)
    after = snapshot(queued)
    assert after["id"] == before["id"] and after["incarnation"] == before["incarnation"]
    assert not after["saved_draft"] and after["live"] and not view()["start"]
    receipts = starts_file.read_text().splitlines()
    assert len(receipts) == len(starts) + 1 and receipts[:-1] == starts
    active = json.loads(receipts[-1])
    assert active["cwd"] == after["task"]["worktree_path"]
    assert snapshot(blocker)["saved_draft"]
    started = birth(active["pid"])
    driver.click("#native-stop")
    wait_for(lambda: birth(active["pid"]) != started, "queued task provider was not reaped")


def exercise_native_task(driver, owned, binary, env, fixture, device_runner=None):
    repository, baseline = fixture
    runtime = Path("/run/user") / str(os.getuid())
    bus = runtime / "bus"
    if not bus.is_socket():
        raise RuntimeError("native approval smoke needs a real user systemd bus")
    # The desktop remains on its private display/session bus. Only the native
    # host connects to the user's systemd manager for its transient scope.
    host_env = {**env, "XDG_RUNTIME_DIR": str(runtime), "DBUS_SESSION_BUS_ADDRESS": f"unix:path={bus}"}
    log = owned / "native-task-host.log"
    with log.open("wb") as output:
        host = subprocess.Popen([binary, "--jterm-session-host"], cwd=owned, env=host_env,
                                stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                start_new_session=True)
    socket_file = Path(env["JTERM_WORKSPACE_STATE_DIR"]) / "run" / "host.sock"
    starts_file = owned / "native-provider-starts"
    receipts = owned / "native-approval-receipts"
    verification_count = owned / "native-verification-count"
    verification_gate = owned / "native-verification-gate"
    gate_path = shlex.quote(str(verification_gate))
    recipe = (
        f"printf 'run\\n' >> {shlex.quote(str(verification_count))}; "
        "printf 'AETHER_VERIFICATION_STARTED\\n'; "
        f"for step in $(seq 1 360); do test -f {gate_path} && break; sleep .05; done; "
        f"test -f {gate_path} && grep -q 'edited inside the native fixture worktree' tracked.txt "
        "&& printf 'AETHER_VERIFICATION_PASSED\\n'"
    )
    provider_identity = None
    device_checked = False
    device_handoff = None

    def status():
        return driver.execute("""
            return {
              status: document.querySelector('#native-status').textContent,
              detail: document.querySelector('#native-detail').textContent,
              lifecycle: document.querySelector('#native-lifecycle').textContent,
              worktree: document.querySelector('#native-worktree').textContent,
              output: document.querySelector('#native-output').textContent,
              approval: document.querySelector('#native-approvals').textContent,
              hasApproval: Boolean(document.querySelector('#native-approvals button:not(:disabled)')),
              finish: !document.querySelector('#native-finish').disabled,
              canOpen: !document.querySelector('#native-open').disabled,
              canInspect: !document.querySelector('#native-inspect').disabled,
              canVerify: !document.querySelector('#native-verify').disabled,
              canAccept: !document.querySelector('#native-accept-verified').disabled,
              verification: document.querySelector('#native-verification-status').textContent,
              verificationOutput: document.querySelector('#native-verification-output').textContent,
              inspectionValidation: document.querySelector('#native-validation').textContent,
              options: Array.from(document.querySelector('#native-select').options, option=>option.value),
              diff: document.querySelector('#native-diff').textContent,
            };
        """)

    def show_tasks():
        for selector in ["#agent-workspace", "#workspace-native"]:
            if not driver.execute(f"return document.querySelector('{selector}').open;"):
                driver.click(f"{selector} > summary")
        wait_for(lambda: driver.execute("return !document.querySelector('#native-refresh').disabled;"),
                 "native task catalog did not load")

    def command(kind, values):
        return workspace_command(socket_file, kind, values)

    def reopen_task(task):
        nonlocal device_checked
        driver.close()
        if device_runner is not None and not device_checked:
            receiver_args = [str(device_runner), str(binary), env["JTERM_WORKSPACE_STATE_DIR"], task]
            receiver_settings = (
                "FORGE_NATIVE_RECEIVER_APP", "FORGE_NATIVE_RECEIVER_BINARY",
                "FORGE_NATIVE_RECEIVER_SHA256", "FORGE_NATIVE_RECEIVER_GTK_PROBE", "FORGE_NATIVE_RECEIVER_OUTPUT",
                "RUST_NATIVE_RECEIVER_APP", "RUST_NATIVE_RECEIVER_BINARY",
                "RUST_NATIVE_RECEIVER_SHA256", "RUST_NATIVE_RECEIVER_PROBE", "RUST_NATIVE_RECEIVER_OUTPUT",
            )
            receiver_env = {**env, **{key: os.environ[key] for key in receiver_settings if key in os.environ}}
            receiver = subprocess.Popen(receiver_args, env=receiver_env, stdin=subprocess.DEVNULL,
                                        start_new_session=True)
            try:
                if code := receiver.wait(timeout=90):
                    raise subprocess.CalledProcessError(code, receiver_args)
            finally:
                if receiver.poll() is None:
                    stop_driver(receiver)
            device_checked = True
        driver.open(binary)
        wait_for(lambda: opened_page(driver), "Aether did not reopen for the native task")
        show_tasks()
        wait_for(lambda: (view := status())["canOpen"] and task in view["options"],
                 "shared native task was absent after reopening")
        selected = driver.execute("return document.querySelector('#native-select').value;")
        if selected != task:
            row = status()["options"].index(task)
            driver.type("#native-select", "\ue011" + "\ue015" * row)
            wait_for(lambda: driver.execute("return document.querySelector('#native-select').value;") == task,
                     "could not select the exact saved native task")
        driver.click("#native-open")

    def host_ready():
        if host.poll() is not None:
            raise RuntimeError("the isolated native task host exited")
        try:
            return "Ok" in command("NativeCatalog", {"after": None, "limit": 1})
        except (OSError, KeyError, ValueError):
            return False

    try:
        wait_for(host_ready, "native task host did not bind")
        show_tasks()
        assert driver.execute("return document.querySelector('#native-start').disabled;")
        driver.type("#native-repository", str(repository))
        driver.type("#native-title", "Isolated native approval fixture")
        driver.type("#native-goal", "Review the fixture approval")
        driver.type("#native-verification-recipe", recipe)
        driver.click("#native-consent")
        driver.click("#native-start")
        wait_for(lambda: status()["hasApproval"], "the scoped Codex approval did not reach Aether", timeout=20)
        presented = status()
        assert "printf fixture-only" in presented["approval"] and "pending request" in presented["output"]
        assert presented["lifecycle"] == "Waiting for approval"
        assert not presented["canVerify"] and not verification_count.exists()
        entries = command("NativeCatalog", {"after": None, "limit": 4})["Ok"]["NativeCatalog"]["entries"]
        assert len(entries) == 1
        task = entries[0]["id"]
        snapshot = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
        worktree = Path(snapshot["task"]["worktree_path"])
        assert snapshot["task"]["base_commit"] == baseline and worktree.parent.name == "native-worktrees"
        assert worktree != repository and "edited inside" in (worktree / "tracked.txt").read_text()
        assert (repository / "tracked.txt").read_text() == "original native fixture baseline\n"
        starts = starts_file.read_text().splitlines()
        assert len(starts) == 1
        launch = json.loads(starts[0])
        assert Path(launch["cwd"]) == worktree and "-codex-" in launch["cgroup"] and ".scope" in launch["cgroup"]
        provider_identity = launch["pid"], birth(launch["pid"])
        assert provider_identity[1] and not receipts.exists()
        conflict = command("AttachNative", {"id": task, "incarnation": snapshot["incarnation"], "view": "competing-native-task"})
        assert "another" in conflict["Err"].lower(), conflict

        assert birth(provider_identity[0]) == provider_identity[1]
        reopen_task(task)
        assert birth(provider_identity[0]) == provider_identity[1]
        wait_for(lambda: status()["hasApproval"], "reopened Aether did not regain the pending native approval")
        assert status()["approval"] == presented["approval"] and not receipts.exists()
        if device_checked:
            pending = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
            assert pending["view"]["pending_approvals"] == snapshot["view"]["pending_approvals"]
        driver.click("#native-approvals button")
        wait_for(lambda: status()["finish"] and "Decline observed" in status()["output"],
                 "native provider did not receive the explicit decline")
        assert [json.loads(line) for line in receipts.read_text().splitlines()] == [{"decision": "decline"}]
        assert starts_file.read_text().splitlines() == starts
        # Ordinary UI follow-up continues the same reviewed provider session.
        followup_receipts = owned / "native-followup-prompts"
        wait_for(lambda: driver.execute("return !document.querySelector('#native-followup-input').disabled"),
                 "review point did not enable the native follow-up composer")
        driver.type("#native-followup-input", "AETHER_NATIVE_FOLLOWUP_WITNESS")
        assert driver.execute("return document.querySelector('#native-followup-send').disabled")
        assert not followup_receipts.exists(), "unapproved text reached the provider"
        driver.click("#native-followup-consent")
        driver.click("#native-followup-send")
        wait_for(lambda: "AETHER_NATIVE_FOLLOWUP_BUSY" in status()["output"],
                 "follow-up did not reach the existing provider")
        assert driver.execute("return document.querySelector('#native-followup-send').disabled")
        observed = [json.loads(line) for line in followup_receipts.read_text().splitlines()]
        assert len(observed) == 1 and observed[0]["pid"] == provider_identity[0]
        assert observed[0]["thread"] == launch["thread"]
        assert starts_file.read_text().splitlines() == starts
        (owned / "native-followup-release").touch()
        wait_for(lambda: status()["finish"] and "AETHER_NATIVE_FOLLOWUP_RESPONSE" in status()["output"],
                 "second native response did not become visible at review")
        assert len(followup_receipts.read_text().splitlines()) == 1
        if device_checked:
            returned = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
            assert returned["id"] == task and returned["incarnation"] == snapshot["incarnation"]
            assert returned["live"] and returned["runtime_epoch"] == snapshot["runtime_epoch"]
            device_handoff = dict(
                task_id=task, incarnation=returned["incarnation"], runtime_epoch=returned["runtime_epoch"],
                provider_pid=observed[0]["pid"],
                provider_thread=observed[0]["thread"], provider_launches=len(starts),
                approval_decision="decline", followup_count=len(observed),
            )
        driver.click("#native-finish")
        wait_for(lambda: status()["canInspect"] and birth(provider_identity[0]) != provider_identity[1],
                 "native Finish did not release the real provider scope")
        driver.click("#native-inspect")
        wait_for(lambda: "edited inside the native fixture worktree" in status()["diff"], "task diff was not inspected")
        assert status()["canVerify"] and not status()["canAccept"] and not verification_count.exists()
        assert driver.execute("return document.querySelector('#native-verification-command').textContent;") == recipe
        assert driver.execute("return document.querySelector('#native-verification-shell').textContent;") == "Shell /bin/sh"
        driver.click("#native-verify")
        wait_for(lambda: (view := status())["verification"] == "Running"
                 and "AETHER_VERIFICATION_STARTED" in view["verificationOutput"],
                 "the host verification PTY did not start")
        assert verification_count.read_text().splitlines() == ["run"]
        assert not status()["canAccept"] and not status()["canInspect"]
        reopen_task(task)
        wait_for(lambda: (view := status())["verification"] == "Running"
                 and "AETHER_VERIFICATION_STARTED" in view["verificationOutput"],
                 "reopened Aether did not recover the live verification PTY")
        assert verification_count.read_text().splitlines() == ["run"]
        verification_gate.touch()
        wait_for(lambda: (view := status())["verification"] == "Passed"
                 and "AETHER_VERIFICATION_PASSED" in view["verificationOutput"],
                 "host verification did not pass")
        first_check = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]["validation"]
        assert first_check["evidence"]["cwd"] == str(worktree)
        assert first_check["evidence"]["shell"] == "/bin/sh"
        assert first_check["evidence"]["command"] == recipe
        assert first_check["evidence"]["unchanged_after_run"] and not status()["canAccept"]

        driver.click("#native-inspect")
        wait_for(lambda: status()["canAccept"], "current verified evidence was not eligible for acceptance")
        with (worktree / "tracked.txt").open("a") as tracked:
            tracked.write("external edit after inspection\n")
        driver.click("#native-accept-verified")
        wait_for(lambda: "Validation evidence is stale" in status()["status"],
                 "host did not reject stale worktree evidence")
        assert not status()["canAccept"] and status()["lifecycle"] != "Completed"
        wait_for(lambda: (view := status())["canVerify"] and view["verification"] == "Needs review",
                 "fresh verification was not available after stale evidence")
        driver.click("#native-verify")
        wait_for(lambda: status()["verification"] == "Passed", "explicit verification rerun did not pass")
        assert verification_count.read_text().splitlines() == ["run", "run"]
        driver.click("#native-inspect")
        wait_for(lambda: (view := status())["canAccept"] and "external edit after inspection" in view["diff"],
                 "fresh reviewed diff did not enable acceptance")
        driver.click("#native-accept-verified")
        wait_for(lambda: status()["lifecycle"] == "Completed", "verified work was not accepted by the host")
        reopened = command("InspectNative", {"id": task})["Ok"]["Native"]["snapshot"]
        assert reopened["incarnation"] == snapshot["incarnation"] and reopened["task"]["status"] == "completed"
        assert reopened["validation"]["run_id"] != first_check["run_id"]
        assert reopened["validation"]["evidence"]["fingerprint"] != first_check["evidence"]["fingerprint"]
        reopen_task(task)
        wait_for(lambda: status()["lifecycle"] == "Completed", "accepted task could not reopen")
        assert not status()["canAccept"] and not status()["canVerify"]
        assert verification_count.read_text().splitlines() == ["run", "run"]
        assert (repository / "tracked.txt").read_text() == "original native fixture baseline\n"
        assert starts_file.read_text().splitlines() == starts
        exercise_native_tools(driver, command, task, reopened, starts_file)
        exercise_native_mission(driver, owned, command, reopen_task, task, reopened, starts_file)
        followup = exercise_native_context(driver, owned, command, reopen_task, task, starts_file, repository)
        exercise_native_manual_acceptance(driver, command, reopen_task, followup, starts_file)
        exercise_native_queue(driver, command, reopen_task, task, repository, starts_file)
        assert verification_count.read_text().splitlines() == ["run", "run"]
        assert (repository / "tracked.txt").read_text() == "original native fixture baseline\n"
        print(json.dumps({
            "native_task_shared_host_isolated_worktree": True,
            "native_task_codex_systemd_scope": True,
            "native_task_conflicting_view_refused": True,
            "native_task_reopens_exact_pending_approval": True,
            "native_task_decline_receipt_once": True,
            "native_task_followup_requires_explicit_sharing": True,
            "native_task_followup_uses_same_process_and_thread_once": True,
            "native_task_followup_busy_send_disabled_and_response_visible": True,
            "native_task_external_device_handoff_checked": device_checked,
            "native_task_external_device_handoff": device_handoff,
            "native_task_finish_and_read_only_diff": True,
            "native_verification_explicit_and_owned": True,
            "native_verification_reopens_running_without_replay": True,
            "native_acceptance_rejects_stale_worktree_evidence": True,
            "native_verified_acceptance_persists_after_reopen": True,
            "native_context_persists_redacted_material_and_rejects_stale_save": True,
            "native_context_preview_rejects_changed_shared_revision": True,
            "native_context_opens_unsent_draft_then_separate_native_task": True,
            "native_mission_links_exact_worktree_and_run": True,
            "native_mission_cas_keeps_local_edit_and_reopens_saved_plan": True,
            "native_mission_freezes_observed_commit_and_keeps_stale_checks_pending": True,
            "native_tools_pages_to_exact_native_validation": True,
            "native_tools_refuses_replaced_revision_without_launch": True,
            "native_manual_acceptance_rejects_unreviewed_worktree_edit": True,
            "native_manual_acceptance_persists_without_validation": True,
            "native_queue_persists_drafts_dependencies_and_rejects_stale_update": True,
            "native_queue_ready_does_not_launch_until_explicit_consent": True,
        }), flush=True)
    except Exception:
        print("Native task fixture:", log.read_text()[-4000:], status() if driver.session is not None else "GUI closed")
        raise
    finally:
        verification_gate.touch()
        if starts_file.is_file():
            for entry in starts_file.read_text().splitlines():
                with contextlib.suppress(ValueError, KeyError, FileNotFoundError, ProcessLookupError):
                    pid = json.loads(entry)["pid"]
                    args = Path(f"/proc/{pid}/cmdline").read_bytes()
                    if os.fsencode(owned / "bin" / "native-codex-fixture.py") in args.split(b"\0"):
                        os.kill(pid, signal.SIGTERM)
        stop_driver(host)


def exercise_notebook(driver, owned):
    from hashlib import sha256

    source = owned / "native-cells.jtnb.md"
    ran = owned / "notebook-explicit-run"
    late = owned / "notebook-child-escaped-stop"
    document = (
        "# Native cells\n\n"
        "<script>document.body.dataset.notebookExecuted = 'yes'</script>\n\n"
        "```shell\n"
        "printf 'NOTE_OUT\\n'\nprintf 'NOTE_ERR\\n' >&2\n"
        f"pwd > {shlex.quote(str(ran))}\nexit 17\n"
        "```\n\n"
        "```sh\n"
        f"(sleep 3; printf child > {shlex.quote(str(late))}) &\n"
        "printf 'PARTIAL_OUT\\n'\nprintf 'PARTIAL_ERR\\n' >&2\nwait\n"
        "```\n\n"
        "```javascript\nthrow Error('read-only fence')\n```\n"
    ).encode()
    source.write_bytes(document)
    fingerprint = sha256(document).hexdigest()
    driver.click("#local-notebook > summary")
    driver.type("#notebook-file", str(source))
    driver.click("#notebook-open")
    wait_for(lambda: driver.execute(
        f"return document.querySelector('#notebook-source-id').textContent.includes('{fingerprint}')"),
        "exact native notebook source did not open")
    assert not ran.exists() and not late.exists()
    assert driver.execute("""
        return !document.body.dataset.notebookExecuted &&
          !document.querySelector('[data-notebook-cell="5"] button') &&
          document.querySelectorAll('[data-notebook-run]').length === 2 &&
          document.querySelector('#notebook-run-result').hidden;
    """)
    driver.type("#notebook-query", "partial_out")
    wait_for(lambda: driver.execute("""
        return document.querySelector('[data-notebook-cell="3"] mark')?.textContent === 'PARTIAL_OUT';
    """), "notebook search did not jump to the original source")
    driver.click("#notebook-match-case")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#notebook-matches').textContent === 'No matches' &&
            !document.querySelector('#notebook-parts mark');
    """), "case-sensitive Find kept a stale notebook result")
    driver.clear("#notebook-query")
    driver.type("#notebook-query", "printf\ue00f")  # Page Down to the next matching cell.
    wait_for(lambda: driver.execute("""
        return document.querySelector('#notebook-location').textContent.startsWith('Cell 2 · Line ') &&
            document.querySelector('[data-notebook-cell="3"] mark')?.textContent === 'printf';
    """), "Page Down did not move to the next matching cell")
    driver.type("#notebook-query", "\ue007")
    assert driver.execute("""
        return document.activeElement.id === 'notebook-query' &&
            document.querySelector('#notebook-matches').textContent === '4 / 5' &&
            document.querySelector('[data-notebook-cell="3"] mark')?.textContent === 'printf' &&
            document.querySelector('#notebook-run-result').hidden;
    """)
    assert not ran.exists() and not late.exists()

    def result():
        return driver.execute("""
            return {
                title: document.querySelector('#notebook-run-title').textContent,
                stdout: document.querySelector('#notebook-stdout').textContent,
                stderr: document.querySelector('#notebook-stderr').textContent,
                locked: document.querySelector('#notebook-close').disabled,
            };
        """)

    # WebKit can see the fingerprint before the file-open operation has
    # unlocked the controls. Exercise keyboard activation as well as the
    # pointer path on the second cell. Neither command may be retried.
    wait_for(lambda: driver.execute("""return !document.querySelector('[data-notebook-run="1"]').disabled"""),
             "the first notebook cell did not become runnable")
    driver.type('[data-notebook-run="1"]', "\ue007")
    try:
        wait_for(lambda: result()["title"].endswith("Exited (exit 17)"), "cell exit receipt not rendered")
    except AssertionError as error:
        raise AssertionError((str(error), ran.is_file(), result()["locked"], result()["title"])) from error
    assert result() == {"title": "Cell 1 · shell · Exited (exit 17)",
                        "stdout": "NOTE_OUT\n", "stderr": "NOTE_ERR\n", "locked": False}
    assert ran.is_file()
    execution_directory = Path(ran.read_text().strip())
    assert execution_directory != owned and execution_directory.name.startswith("jterm-notebook-")

    driver.click('[data-notebook-run="3"]')
    def partial():
        current = result()
        return current["stdout"] == "PARTIAL_OUT\n" and current["stderr"] == "PARTIAL_ERR\n" and current["locked"]
    wait_for(partial, "live partial stdout/stderr did not arrive")
    driver.click('[data-notebook-stop="3"]')
    wait_for(lambda: result()["title"].endswith("Stopped (signal 9)"), "cell stop receipt not rendered")
    assert result() == {"title": "Cell 2 · sh · Stopped (signal 9)",
                        "stdout": "PARTIAL_OUT\n", "stderr": "PARTIAL_ERR\n", "locked": False}
    time.sleep(3.1)
    assert not late.exists(), "stopped cell left a live child"

    driver.click("#notebook-close")
    wait_for(lambda: not execution_directory.exists(), "closed notebook working directory was not removed")
    ran.unlink()
    driver.type("#notebook-file", str(source))
    driver.click("#notebook-open")
    wait_for(lambda: driver.execute(
        f"""return !document.querySelector('#notebook-document').hidden &&
             document.querySelector('#notebook-run-result').hidden &&
             document.querySelector('#notebook-query').value === '' &&
             !document.querySelector('#notebook-match-case').checked &&
             document.querySelector('#notebook-location').textContent === '' &&
             !document.querySelector('#notebook-parts mark') &&
             document.querySelector('#notebook-source-id').textContent.includes('{fingerprint}')"""),
        "notebook did not reopen with unchanged source and no run")
    assert not ran.exists() and not late.exists()
    driver.click("#notebook-close")
    print(json.dumps({"notebook_native_file_open_and_reopen": True,
                      "notebook_exit_code_and_split_streams": True,
                      "notebook_stop_kept_partial_output_and_no_group_child_write": True}), flush=True)


def request_window_close(window, env=os.environ):
    """Send the same X11 close request as a window manager in a private Xvfb."""
    import ctypes

    class Data(ctypes.Union):
        _fields_=[('longs',ctypes.c_long*5)]
    class Client(ctypes.Structure):
        _fields_=[('type',ctypes.c_int),('serial',ctypes.c_ulong),('send_event',ctypes.c_int),
                  ('display',ctypes.c_void_p),('window',ctypes.c_ulong),('message_type',ctypes.c_ulong),('format',ctypes.c_int),('data',Data)]
    class Event(ctypes.Union):
        _fields_=[('client',Client),('pad',ctypes.c_long*24)]
    xlib=ctypes.CDLL('libX11.so.6')
    xlib.XOpenDisplay.argtypes=[ctypes.c_char_p]
    xlib.XOpenDisplay.restype=ctypes.c_void_p
    xlib.XInternAtom.argtypes=[ctypes.c_void_p,ctypes.c_char_p,ctypes.c_int]
    xlib.XInternAtom.restype=ctypes.c_ulong
    xlib.XSendEvent.argtypes=[ctypes.c_void_p,ctypes.c_ulong,ctypes.c_int,ctypes.c_long,ctypes.POINTER(Event)]
    xlib.XSync.argtypes=[ctypes.c_void_p,ctypes.c_int]
    xlib.XCloseDisplay.argtypes=[ctypes.c_void_p]
    display=xlib.XOpenDisplay(env['DISPLAY'].encode())
    assert display
    try:
        event=Event()
        event.client.type=33
        event.client.display=display
        event.client.window=int(window)
        event.client.message_type=xlib.XInternAtom(display,b'WM_PROTOCOLS',0)
        event.client.format=32
        event.client.data.longs[0]=xlib.XInternAtom(display,b'WM_DELETE_WINDOW',0)
        assert xlib.XSendEvent(display,int(window),0,0,ctypes.byref(event))
        xlib.XSync(display,0)
    finally:
        xlib.XCloseDisplay(display)


def exercise_ide_launch(driver, target):
    def welcome_state():
        return driver.execute("""
            const welcome = document.getElementById('terminal-empty');
            const inert = document.getElementById('terminal-panes').inert;
            const hosts = welcome.querySelectorAll(':scope > .weather-art');
            const host = hosts.length === 1 ? hosts[0] : null;
            const hidden = host && getComputedStyle(host).display === 'none';
            const aura = welcome.querySelector(':scope > .welcome-aura');
            const landscape = welcome.querySelector(':scope > .welcome-landscape');
            const orb = aura?.querySelector('.aura-orb');
            // A covered IDE launch can precede the first wallpaper paint.
            // Only the unpainted observer host may stand in for the scene.
            let scene = 'incomplete';
            if (inert && hidden && !host.shadowRoot && !host.childElementCount &&
                !welcome.querySelector('.welcome-aura, .welcome-landscape, .aura-orb')) {
                scene = 'unmounted';
            } else if (host && orb && landscape) {
                const front = host.shadowRoot?.querySelector('canvas:last-child');
                const painted = host.clientWidth && host.clientHeight && front?.width && front.height;
                if (inert ? hidden : painted) scene = getComputedStyle(orb).animationPlayState;
            }
            return [inert, getComputedStyle(welcome).visibility,
                getComputedStyle(welcome.querySelector('.symbol-spark')).animationPlayState, scene];
        """)

    def ready():
        return driver.execute("""
            const get = id => document.getElementById(id);
            return get('terminal-tools').dataset.center === 'vim9-workbench' &&
                get('vim9-screen').dataset.source === 'vim9' &&
                get('vim9-project').dataset.line && !get('vim9-input').disabled &&
                !get('local-tab-list').childElementCount;
        """)

    def editing(filename):
        return driver.execute("""
            const get = id => document.getElementById(id);
            const viewport = get('vim9-viewport'), grid = get('vim9-screen');
            return document.activeElement === get('vim9-input') &&
                get('vim9-status').textContent.includes(arguments[0]) &&
                !get('vim9-project').open && viewport.clientHeight >= innerHeight * 0.4 &&
                grid.clientHeight <= viewport.clientHeight && grid.clientWidth <= viewport.clientWidth;
        """, [filename])

    wait_for(ready, "IDE launch did not open a single live editor")
    covered = welcome_state()
    assert covered[:3] == [True, "hidden", "paused"] and covered[3] in ("paused", "unmounted"), (
        f"unexpected covered welcome state: {covered}")
    if target.is_dir():
        wait_for(lambda: driver.execute("""
            return document.activeElement.id === 'vproject-query' &&
                document.querySelector('#vproject-root').textContent === arguments[0] &&
                document.querySelector('#vim9-project').hasAttribute('data-picker');
        """, [str(target)]), "project launch did not focus the file picker")
        driver.type("#vproject-query", "first")
        wait_for(lambda: driver.execute("""
            return document.querySelector('#vproject-choices button[aria-selected=true]')?.textContent === 'first.rs';
        """), "missing project file")
        driver.type("#vproject-query", "\ue007")
        wait_for(lambda: editing("first.rs"), "project choice did not return to a fitted Vim grid")
    else:
        wait_for(lambda: editing(target.name), "new file did not receive focus and a fitted grid")
        assert not target.exists(), "opening a new file wrote to disk"
        driver.type("#vim9-input", "itest\ue00c")
        wait_for(lambda: driver.execute("return document.querySelector('#vim9-status').textContent.includes('Modified')"),
                 "Vim did not receive the edit")
        # A standalone IDE has no local shell in the window-close roster.
        # GTK still needs to ask before terminating the live editor.
        def windows(pattern):
            return subprocess.run(["xdotool", "search", "--onlyvisible", "--name", pattern],
                                  capture_output=True, text=True, timeout=5).stdout.split()
        owner, = windows("^Aether")
        request_window_close(owner)
        wait_for(lambda: windows("^Close Aether$"), "missing native confirmation for unsaved Vim")
        dialog, = windows("^Close Aether$")
        subprocess.run(["xdotool", "windowfocus", "--sync", dialog, "key", "Return"], check=True, timeout=5)
        wait_for(lambda: not windows("^Close Aether$"), "Vim window close was not cancelled")
        subprocess.run(["xdotool", "windowfocus", "--sync", owner], check=True, timeout=5)
        assert ready() and not target.exists(), "cancelling the close saved or lost the editor"
        driver.command("POST", "/refresh", {})
        wait_for(lambda: ready() and editing(target.name), "reload did not reattach the editor")
        assert not target.exists(), "reloading saved an unsaved file"
        driver.type("#vim9-input", "\ue009s\ue000")
        wait_for(lambda: target.exists() and target.read_text() == "test\n",
                 "saving after reload lost the edited buffer")
    driver.click("#vim9-quit")
    wait_for(lambda: driver.execute("return !document.querySelector('#vim9-release').disabled"),
             "IDE launch did not shut down cleanly")
    driver.click("#vim9-release")
    driver.click("#center-back")
    wait_for(lambda: welcome_state() == [False, "visible", "running", "running"],
             "returning to the terminal did not restore the welcome screen")
    driver.command("POST", "/refresh", {})
    wait_for(lambda: opened_page(driver) and driver.execute("""
        return !document.querySelector('#vim9-open').disabled && document.querySelector('#vim9-viewport').hidden;
    """), "reloading replayed a closed IDE launch")
    print(json.dumps({"vim9_ide_launch": "project" if target.is_dir() else "new_file",
                      "no_launch_replay": True, "fitted_grid": True}), flush=True)


def exercise_vim9_project(driver, source):
    def view():
        return driver.execute("""
            const el=id=>document.querySelector('#vproject-'+id), project=document.querySelector('#vim9-project');
            return {labels:Array.from(el('choices').children,b=>b.textContent),
                status:el('status').textContent,file:document.querySelector('#vim9-status').textContent,
                root:el('root').textContent, jobs:el('jobs').textContent, output:el('output').textContent,
                diagnostics:el('diagnostics').textContent,line:project.dataset.line,col:project.dataset.byteColumn,windows:project.dataset.windowCount};
        """)

    def pick(title):
        wait_for(lambda: title in view()["labels"], f"missing Vim project choice {title}")
        index = view()["labels"].index(title) + 1
        driver.click(f"#vproject-choices button:nth-child({index})")

    def find(text):
        driver.clear("#vproject-query")
        driver.type("#vproject-query", text)
        driver.click("#vproject-lookup button")

    driver.click("#vim9-project > summary")
    try:
        pick("src/")
        wait_for(lambda: view()["root"].endswith("/src"), "Vim project tree did not enter directory")
        pick("note.txt")
        wait_for(lambda: "note.txt" in view()["file"], "Vim did not open the chosen project file")
        find("src/note.txt:2:4")
        pick("src/note.txt")
        wait_for(lambda: (view()["line"], view()["col"]) == ("2", "4"), "Vim file:line:byte-column navigation")
        find(">split vertically")
        pick("Split editor vertically")
        wait_for(lambda: view()["windows"] == "2", "Vim command palette did not create a split")
        driver.type("#vproject-search-query", "project_evi.*")
        driver.click("#vproject-regex")
        driver.click("#vproject-case option[value='ignore']")
        driver.type("#vproject-glob", "src/*.txt")
        driver.click("#vproject-search button")
        wait_for(lambda: "1 matches" in view()["jobs"] and "note.txt" in view()["diagnostics"], "Vim project search with quickfix evidence")
        driver.type("#vim9-input", "gg0")
        wait_for(lambda: view()["line"] == "1", "Vim did not move to the first line")
        driver.click("#vproject-diagnostics button")
        wait_for(lambda: (view()["line"], view()["col"]) == ("2", "4"),
                 "the retained diagnostic did not resolve to the original UTF-8 byte column")
        driver.type("#vproject-build-command", "printf 'AETHER_BUILD_OUTPUT\\n'; exit 7")
        driver.click("#vproject-build button")
        wait_for(lambda: "Build exit 7" in view()["jobs"] and "AETHER_BUILD_OUTPUT" in view()["output"], "Vim build output and exit code")
        driver.clear("#vproject-build-command")
        driver.type("#vproject-build-command", "sleep 15")
        driver.click("#vproject-build button")
        wait_for(lambda: "Build running" in view()["jobs"], "Vim build did not start")
        driver.click("#vproject-stop-build")
        wait_for(lambda: "Build stopped" in view()["jobs"], "Vim build did not stop")
        # Close the split with Vim's own action and return to the original file.
        driver.type("#vim9-input", ":close\ue007")
        wait_for(lambda: view()["windows"] == "1", "Vim did not close its split")
        find(source.name)
        pick(source.name)
        wait_for(lambda: source.name in view()["file"], "Vim project picker did not return to original buffer")
    except Exception:
        print("Vim project:", view(), flush=True)
        raise
    driver.click("#vim9-project > summary")
    print(json.dumps({"native_vim9_project": ["tree", "file:line:byte-column", "palette", "regex and glob",
                                               "diagnostic byte column", "build exit/output", "cancel"]}), flush=True)


def exercise_vim9_surface(driver, source, owned, choose):
    """Use Vim's real cursor, visual selection and scroll state as witnesses."""
    sheet = source.parent / "gesture.txt"
    sheet.write_text("First\n中XYZ\n" + "".join(f"line {i}\n" for i in range(3, 150)))
    output = owned / "vim-selection"
    top = owned / "vim-topline"
    # Keep fixture setup and witness commands shorter than the input queue.
    # The pointer, selection, scroll and picker still use native input.
    setup = owned / "gestures.vim"
    setup.write_text(
        "set mouse=a nowrap nonumber norelativenumber signcolumn=no foldcolumn=0\n"
        "normal! gg0\n"
        "command! ProbeSelection call writefile([getreg('\"')], expand('~/vim-selection'))\n"
        "command! ProbeTop call writefile([string(line('w0'))], expand('~/vim-topline'))\n"
        "call writefile(['ready'], expand('~/gestures-ready'))\n")
    chord = "\ue009\ue008"
    enter = "\ue007"

    def view():
        return driver.execute("""
            const current = document.querySelector('#vim9-project'), canvas = document.querySelector('#vim9-render');
            const viewport = document.querySelector('#vim9-viewport');
            return {file:document.querySelector('#vim9-status').textContent, line:current.dataset.line,
                    col:current.dataset.byteColumn, focus:document.activeElement.id, tools: current.open,
                    active:document.querySelector('#vproject-query').getAttribute('aria-activedescendant'),
                    selected:document.querySelector('#vproject-choices [aria-selected=true]')?.textContent,
                    native:!canvas.hidden, buffers:document.querySelector('#vproject-buffers').childElementCount,
                    fits:canvas.clientWidth<=viewport.clientWidth && canvas.clientHeight<=viewport.clientHeight,
                    error:document.querySelector('#vim9-error').textContent};
        """)

    def cell(col, row):
        return driver.execute("""
            const canvas = document.querySelector('#vim9-render');
            canvas.scrollIntoView({block:'center'});
            const r = canvas.getBoundingClientRect(), input = document.querySelector('#vim9-input').getBoundingClientRect();
            return {x:Math.floor(r.x+(arguments[0]+.5)*input.width/6),
                    y:Math.floor(r.y+(arguments[1]+.5)*input.height)};
        """, [col, row])

    def gesture(start, end=None):
        actions = [{"type":"pointerMove", "duration":0, **start}, {"type":"pointerDown", "button":0}]
        if end:
            actions.append({"type":"pointerMove", "duration":100, **end})
        actions.append({"type":"pointerUp", "button":0})
        driver.command("POST", "/actions", {"actions": [{
            "type":"pointer", "id":"vim-grid", "parameters":{"pointerType":"mouse"}, "actions":actions,
        }]})

    try:
        choose(path=sheet)
        wait_for(lambda: sheet.name in view()["file"] and view()["buffers"] >= 2 and view()["native"],
                 "a second native chooser did not open a buffer in the current Vim")
        driver.type("#vim9-input", f":source ~/{setup.name}" + enter)
        wait_for(lambda: (owned / "gestures-ready").exists() and (current := view())["native"]
                 and current["file"].endswith(" · n"), "Vim did not finish configuring the gesture buffer")
        driver.type("#vim9-input", chord + "g\ue000")
        wait_for(lambda: view()["focus"] == "vproject-query", "Go to line did not open the project picker")
        driver.type("#vproject-query", "3:3")
        wait_for(lambda: view()["selected"] == ":3:3", "Vim quick line lookup did not refresh")
        driver.type("#vproject-query", enter)
        wait_for(lambda: (view()["line"], view()["col"]) == ("3", "3") and view()["focus"] == "vim9-input"
                 and not view()["tools"] and view()["native"] and view()["fits"],
                 "quick-open did not restore focus and a fitted editor grid")
        gesture(cell(1, 1))
        wait_for(lambda: (view()["line"], view()["col"]) == ("2", "1"), "second cell of a wide glyph missed")
        gesture(cell(2, 1))
        wait_for(lambda: (view()["line"], view()["col"]) == ("2", "4"), "UTF-8 pointer column was not byte based")
        gesture(cell(0, 1), cell(2, 1))
        wait_for(lambda: " · v" in view()["file"], "drag did not enter Vim visual mode")
        driver.type("#vim9-input", "y:ProbeSelection" + enter)
        wait_for(lambda: output.exists() and output.read_text() == "中X\n", "a character drag selected the wrong bytes")
        wait_for(lambda: view()["native"] and " · n" in view()["file"], "Vim did not return to normal mode")
        point = cell(2, 1)
        window = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "Aether"],
                                         timeout=4, text=True).splitlines()[-1]
        subprocess.run(["xdotool", "windowfocus", "--sync", window, "mousemove", "--window", window,
                        str(point["x"]), str(point["y"]), "click", "--repeat", "3", "--delay", "120", "5"],
                       timeout=4, check=True)
        driver.type("#vim9-input", ":ProbeTop" + enter)
        wait_for(lambda: top.exists() and top.read_text().strip().isdigit() and int(top.read_text()) > 1,
                 "wheel did not move the pointed Vim window")
        driver.type("#vim9-input", chord + "p\ue000")
        wait_for(lambda: view()["focus"] == "vproject-query", "global palette consumed Vim quick-open")
        driver.type("#vproject-query", source.name)
        wait_for(lambda: view()["selected"] == source.name, "quick file query did not locate the original file")
        driver.type("#vproject-query", enter)
        wait_for(lambda: source.name in view()["file"] and view()["native"] and not view()["tools"],
                 "keyboard quick-open did not restore the first buffer")
    except Exception:
        print("Vim interaction failure", view(), flush=True)
        raise
    print(json.dumps({"vim9_buffer_picker": True, "vim9_keyboard_goto": True,
                      "vim9_wide_glyph_drag": True, "vim9_native_scroll": True}), flush=True)


def exercise_vim9_overlays(driver, owned):
    setup = owned / "native-vim9-overlays.vim"
    accepted = owned / "accepted-completion"
    selection = owned / "vim-menu-selection"
    setup.write_text(
        "set completeopt=menuone,noinsert,noselect\n"
        "new\nsetlocal buftype=nofile bufhidden=wipe noswapfile\n"
        "highlight AetherPopup guifg=#ffffff guibg=#963c2d gui=NONE\n"
        "highlight Pmenu guifg=#ffffff guibg=#335577 gui=NONE\n"
        "highlight PmenuSel guifg=#ffffff guibg=#448866 gui=NONE\n"
        "highlight! link PmenuMatch Pmenu | highlight! link PmenuMatchSel PmenuSel\n"
        f"autocmd CompleteChanged * call writefile([string(complete_info(['selected']).selected)], '{selection}')\n"
        f"command! ProbeChoice call writefile([getline(1)], '{accepted}')\n"
        "inoremap <F6> <C-R>=[complete(col('.'), ['chooseAlpha','chooseBeta']), ''][1]<CR>\n"
        "let g:aether_popup = popup_create(['Native popup'], {'line':4,'col':6,'minwidth':16,'highlight':'AetherPopup'})\n"
        "call setwinvar(g:aether_popup, 'jterm_native_popup', 1)\n")

    def has_color(red, green, blue):
        return driver.execute(f"""
          const screen=document.querySelector('#vim9-screen'), canvas=document.querySelector('#vim9-render');
          if(screen.dataset.source!=='vim9'||canvas.hidden)return false;
          const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          let count=0;
          for(let i=0;i<data.length;i+=4)
            if(data[i]==={red}&&data[i+1]==={green}&&data[i+2]==={blue}&&data[i+3]===255&&++count>150)return true;
          return false;
        """)
    driver.type("#vim9-input", f":source ~/{setup.name}\ue007")
    try:
        wait_for(lambda: has_color(0x96, 0x3c, 0x2d), "authenticated Vim popup pixels did not reach the native Canvas")
    except AssertionError:
        with contextlib.suppress(Exception):
            receipt = driver.execute("""
                const canvas=document.querySelector('#vim9-render'), screen=document.querySelector('#vim9-screen');
                const rect=canvas.getBoundingClientRect(), style=getComputedStyle(canvas);
                const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
                let matching=0, opaque=0;
                for(let i=0;i<pixels.length;i+=4){
                    if(pixels[i+3]===255)opaque++;
                    if(pixels[i]===150&&pixels[i+1]===60&&pixels[i+2]===45&&pixels[i+3]===255)matching++;
                }
                return {source:screen.dataset.source,status:document.querySelector('#vim9-status').textContent,
                    error:document.querySelector('#vim9-error').textContent,
                    focused:document.activeElement?.id, input:document.querySelector('#vim9-input').value,
                    canvas:{width:canvas.width,height:canvas.height,hidden:canvas.hidden,
                        rect:[rect.x,rect.y,rect.width,rect.height],display:style.display,visibility:style.visibility},
                    viewportHidden:document.querySelector('#vim9-viewport').hidden,
                    manualFallback:document.querySelector('#vim9-fallback').checked,
                    expectedColor:[150,60,45,255],requiredMatchingPixels:151,matchingPixels:matching,opaquePixels:opaque};
            """)
            print(json.dumps({"case": "AETHER.VIM9.POPUP.FAILURE", "receipt": receipt}), flush=True)
        raise

    driver.type("#vim9-input", ":call popup_close(g:aether_popup)\ue007")
    wait_for(lambda: not has_color(0x96, 0x3c, 0x2d), "closed Vim popup remained painted")
    driver.type("#vim9-input", "A\ue036")
    wait_for(lambda: has_color(0x33, 0x55, 0x77), "Vim completion menu was not painted on the native Canvas")
    def control_key(key):
        driver.command("POST", "/actions", {"actions": [{"type":"key","id":"editor-keyboard","actions":[
            {"type":"keyDown","value":"\ue009"}, {"type":"keyDown","value":key},
            {"type":"keyUp","value":key}, {"type":"keyUp","value":"\ue009"}]}]})
    assert driver.execute("return document.activeElement.id") == "vim9-input"
    control_key("n")
    wait_for(lambda: selection.is_file() and selection.read_text().strip() == "0", "Vim did not select the first completion")
    control_key("y")
    driver.type("#vim9-input", "\ue00c")
    wait_for(lambda: not has_color(0x33, 0x55, 0x77), "accepted completion remained visible")
    driver.type("#vim9-input", ":ProbeChoice\ue007")
    def completed_choice():
        if accepted.is_file():
            text = accepted.read_text()
            if text.endswith("\n"):
                return text

    choice = wait_for(completed_choice, "Vim did not finish writing its completion selection")
    assert choice == "chooseAlpha\n", repr(choice)
    driver.type("#vim9-input", ":close!\ue007")
    print(json.dumps({"native_vim9_overlays": ["popup pixels and dismissal", "completion pixels", "selection in Vim's own buffer"]}), flush=True)


def vim9_file_chooser(atspi, pid, *, closed=False, title="Open local file in Vim9"):
    from gi.repository import GLib

    try:
        desktop = atspi.get_desktop(0)
        for index in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(index)
            if app is None or app.get_process_id() != pid:
                continue
            for child in range(app.get_child_count()):
                window = app.get_child_at_index(child)
                if (window is not None and window.get_name() == title
                        and window.get_state_set().contains(atspi.StateType.SHOWING)):
                    return None if closed else window
        return closed
    except GLib.GError as error:
        # AT-SPI may retain a window that vanished between enumeration and
        # Get(Name). Retry a fresh tree; never count this as confirmed closure.
        if error.domain != "atspi_error" or "does not exist" not in error.message:
            raise
        return None


def accept_vim9_file(atspi, dialog, path, *, button="Open"):
    def descendants(node):
        for index in range(node.get_child_count()):
            child = node.get_child_at_index(index)
            if child is not None:
                yield child
                yield from descendants(child)

    location = wait_for(lambda: next((node for node in descendants(dialog)
                        if node.get_state_set().contains(atspi.StateType.FOCUSED)
                        and node.get_state_set().contains(atspi.StateType.EDITABLE)), None),
                        "GTK file chooser did not focus its location field")
    assert location.get_editable_text_iface().set_text_contents(str(path))
    wait_for(lambda: atspi.Text.get_text(location.get_text_iface(), 0, -1) == str(path),
             "GTK location differs from the fixture")
    accept = wait_for(lambda: next((node for node in descendants(dialog)
                      if node.get_role() == atspi.Role.PUSH_BUTTON and node.get_name() == button
                      and node.get_state_set().contains(atspi.StateType.SENSITIVE)), None),
                      "GTK file chooser did not enable Open")
    assert accept.get_action_iface().do_action(0)



def accept_native_folder(atspi, dialog, path, *, button="Upload"):
    """Accept an existing folder using the chooser's real keyboard events."""
    from gi.repository import GLib

    def descendants(node):
        try:
            count = node.get_child_count()
        except GLib.GError:
            return
        for index in range(count):
            try:
                child = node.get_child_at_index(index)
            except GLib.GError:
                continue
            if child is not None:
                yield child
                yield from descendants(child)

    home = wait_for(lambda: next((node for node in descendants(dialog)
                    if node.get_name() == "Home" and node.get_role() == atspi.Role.LABEL
                    and node.get_state_set().contains(atspi.StateType.SHOWING)), None),
                    "GTK folder chooser did not expose its Home location")
    rect = home.get_component_iface().get_extents(atspi.CoordType.SCREEN)
    subprocess.run(["xdotool", "mousemove", str(rect.x + rect.width // 2),
                    str(rect.y + rect.height // 2), "click", "1"], check=True, timeout=4)
    subprocess.run(["xdotool", "key", "--clearmodifiers", "ctrl+l"], check=True, timeout=4)
    location = wait_for(lambda: next((node for node in descendants(dialog)
                        if node.get_state_set().contains(atspi.StateType.FOCUSED)
                        and node.get_state_set().contains(atspi.StateType.EDITABLE)), None),
                        "GTK folder chooser did not focus its location field")
    subprocess.run(["xdotool", "key", "--clearmodifiers", "ctrl+a"], check=True, timeout=4)
    subprocess.run(["xdotool", "type", "--clearmodifiers", "--delay", "1", str(path)],
                   check=True, timeout=8)
    try:
        wait_for(lambda: atspi.Text.get_text(location.get_text_iface(), 0, -1).rstrip("/") == str(path).rstrip("/"),
                 "GTK folder chooser location differs from the fixture folder")
    except AssertionError:
        print(json.dumps({"expected_folder": str(path), "typed_location": atspi.Text.get_text(location.get_text_iface(), 0, -1)}), flush=True)
        raise
    accept = wait_for(lambda: next((node for node in descendants(dialog)
                      if node.get_role() == atspi.Role.PUSH_BUTTON and node.get_name() == button
                      and node.get_state_set().contains(atspi.StateType.SENSITIVE)), None),
                      f"GTK folder chooser did not enable {button}")
    assert accept.get_action_iface().do_action(0)


def exercise_vim9_workbench(driver, owned):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    project = owned / "vim-project"
    (project / "src").mkdir(parents=True)
    (project / "Makefile").touch()
    (project / "src" / "note.txt").write_text("First line\n中PROJECT_EVIDENCE\n")
    source = project / "native Vim9 edit.txt"
    source.write_text("AETHER_VIM9_ORIGINAL\n")
    driver.click("#vim9-workbench > summary")

    def choose(button="#vim9-open", path=source):
        driver.click(button)
        chooser = subprocess.check_output(
            ["xdotool", "search", "--sync", "--onlyvisible", "--name", "^Open local file in Vim9$"],
            timeout=10, text=True).splitlines()[-1]
        pid = int(subprocess.check_output(["xdotool", "getwindowpid", chooser], text=True, timeout=5))
        dialog = wait_for(lambda: vim9_file_chooser(Atspi, pid),
                          "GTK file chooser did not expose its accessible window")
        subprocess.run(["xdotool", "windowfocus", "--sync", chooser], check=True, timeout=5)
        subprocess.run(["xdotool", "key", "ctrl+l"], check=True, timeout=5)
        accept_vim9_file(Atspi, dialog, path)
        wait_for(lambda: vim9_file_chooser(Atspi, pid, closed=True), "GTK file chooser did not accept the selected file")

    def editor():
        return driver.execute("""
            const canvas=document.querySelector('#vim9-render');
            const pixels=canvas.getContext('2d').getImageData(0,0,32,32).data;
            return {source:document.querySelector('#vim9-screen').dataset.source,
                status:document.querySelector('#vim9-status').textContent,
                error:document.querySelector('#vim9-error').textContent,
                painted:pixels.some((channel,index)=>index%4===3 && channel>0),
                manualFallback:document.querySelector('#vim9-fallback').checked,
                save:!document.querySelector('#vim9-save').disabled,
                released:!document.querySelector('#vim9-release').disabled};
        """)

    def renderer_ready():
        view = editor()
        return view["source"] == "vim9" and view["painted"] and view["save"] and source.name in view["status"]

    try:
        choose()
        wait_for(renderer_ready, "authenticated Vim9 buffer was not painted over its live PTY", timeout=20)
        driver.type("#vim9-input", "GoAETHER_VIM9_GUI_中\ue00c")
        wait_for(lambda: "Modified" in editor()["status"], "Vim did not own the GUI text edit")
        assert source.read_text() == "AETHER_VIM9_ORIGINAL\n"
        driver.click("#vim9-save")
        first_edit = "AETHER_VIM9_ORIGINAL\nAETHER_VIM9_GUI_中\n"
        wait_for(lambda: source.read_text() == first_edit, "Vim9 save did not persist exact GUI text")
        driver.click("#vim9-fallback")
        wait_for(lambda: editor()["source"] == "terminal", "live compatibility Vim was not shown")
        driver.type("#vim9-input", "GoAETHER_VIM9_PTY_你\ue00c")
        wait_for(lambda: "Modified" in editor()["status"], "compatibility view did not edit the same Vim buffer")
        driver.click("#vim9-fallback")
        wait_for(renderer_ready, "native paint did not resume for the same editor")
        assert source.read_text() == first_edit
        driver.click("#vim9-save")
        final = first_edit + "AETHER_VIM9_PTY_你\n"
        wait_for(lambda: source.read_text() == final, "Vim did not save both edits to the chosen local file")
        exercise_vim9_project(driver, source)
        exercise_vim9_surface(driver, source, owned, choose)
        exercise_vim9_overlays(driver, owned)
        wait_for(renderer_ready, "Vim did not restore the chosen file after closing the scratch window")
        driver.click("#vim9-quit")
        wait_for(lambda: editor()["released"], "workbench did not receive the Vim/PTy exit")
        driver.click("#vim9-release")
        wait_for(lambda: driver.execute("return document.querySelector('#vim9-viewport').hidden;"),
                 "closed workbench retained the departed Vim frame")

        driver.type("#preview-single", str(source))
        driver.click("#preview-show")
        wait_for(lambda: driver.execute("return !document.querySelector('#preview-vim9').hidden;"),
                 "the text preview did not offer a separate Vim9 chooser")
        other = owned / source.name
        other.write_text("Different file with the same basename\n")
        choose("#preview-vim9", other)
        wait_for(lambda: driver.execute("return document.querySelector('#preview-notice').textContent.includes('differs from the preview');"),
                 "Vim opened a different local file with the same name")
        assert driver.execute("return document.querySelector('#vim9-viewport').hidden;")
        choose("#preview-vim9")
        wait_for(renderer_ready, "verified local snapshot did not open in Vim9", timeout=20)
        disconnect = owned / "disconnect-owned-vim.vim"
        disconnect.write_text(
            "let sid = getscriptinfo({'name': 'vim9-ide-bridge.vim'})[0].sid\n"
            "call ch_close(getscriptinfo({'sid': sid})[0].variables.bridge)\n")
        driver.type("#vim9-input", f":source ~/{disconnect.name}\ue007")

        def automatic_fallback():
            view = editor()
            return view["source"] == "terminal" and not view["manualFallback"] and not view["save"]

        wait_for(automatic_fallback, "disconnecting the Vim GUI bridge did not expose the live terminal")
        driver.type("#vim9-input", "GoAETHER_VIM9_AFTER_LOSS_文\ue00c:wq\ue007")
        wait_for(lambda: source.read_text() == final + "AETHER_VIM9_AFTER_LOSS_文\n",
                 "Vim could not save the same buffer after losing its GUI bridge")
        wait_for(lambda: editor()["released"], "compatibility Vim exit did not drain its terminal")
        driver.click("#vim9-release")
    except Exception:
        print("Vim9 editor:", editor(), "chosen file:", source.read_text())
        raise
    print(json.dumps({"native_vim9_exact_chooser_open_and_canvas": True,
                      "native_vim9_preview_refuses_same_name_different_bytes": True,
                      "native_vim9_gui_and_compatibility_edit_same_buffer": True,
                      "native_vim9_saved_exact_unicode_and_graceful_exit": True,
                      "native_vim9_actual_gui_disconnect_preserves_live_pty_input": True}), flush=True)


def private_accessibility_address():
    from gi.repository import Gio, GLib
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    address = bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", None,
                            GLib.VariantType.new("(s)"), Gio.DBusCallFlags.NONE, 5000, None)
    return address.unpack()[0]


def pty_size(identity):
    """Query the same owned shell without writing input or changing focus."""
    pid, stamp = identity
    assert birth(pid) == stamp, "could not read size of the original owned shell"
    fd = os.open(f"/proc/{pid}/fd/0", os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY)
    try:
        rows, cols, _, _ = struct.unpack("HHHH", fcntl.ioctl(fd, termios.TIOCGWINSZ, bytes(8)))
        return rows, cols
    finally:
        os.close(fd)


def exercise_three_restore_fit_x11(driver, owned, binary, tabs, parked, identities, parked_id, *, data_home):
    """Restart while fitted; read PTY sizes without changing pane focus."""
    def state():
        return driver.execute(READ)

    def fit_snapshot():
        return driver.execute("""
            const pane = document.querySelector('#active-pane .viewport');
            const style = getComputedStyle(pane), box = pane.getBoundingClientRect();
            const px = prop => parseFloat(style[prop]) || 0;
            const horizontal = px('borderLeftWidth') + px('borderRightWidth');
            const vertical = px('borderTopWidth') + px('borderBottomWidth');
            const usableWidth = box.width - horizontal - px('paddingLeft') - px('paddingRight')
                - Math.max(0, pane.offsetWidth - pane.clientWidth - horizontal);
            const usableHeight = box.height - vertical - px('paddingTop') - px('paddingBottom');
            if (!document.querySelector('#fit-size').checked || usableWidth <= 0 || usableHeight <= 0) return null;
            return {
                requested: [Number(document.querySelector('#rows').value), Number(document.querySelector('#cols').value)],
                painted: document.querySelector('#cursor-status').textContent,
                measured: [Math.max(1, Math.min(128, Math.floor(usableHeight / 24))),
                           Math.max(1, Math.min(256, Math.floor(usableWidth / 12)))],
            };
        """)

    def fitted_size(snapshot, previous=None):
        match = re.match(r"(\d+) × (\d+) cells", snapshot["painted"]) if snapshot else None
        if snapshot and match and snapshot["requested"] == snapshot["measured"]:
            measured = tuple(snapshot["measured"])
            if (int(match[2]), int(match[1])) == measured and measured != previous:
                return measured
        return None

    def fitted(previous=None):
        return fitted_size(fit_snapshot(), previous)

    def observed_pty_fit(identity, previous, expected, label):
        observations = []
        for _ in range(3):
            before = fit_snapshot()
            actual = pty_size(identity)
            after = fit_snapshot()
            observation = {"pane": label, "expected": expected, "actual_pty": actual,
                           "before": before, "after": after}
            observations.append(observation)
            if fitted_size(before, previous) == fitted_size(after, previous) == expected:
                assert actual == expected, observation
                print(json.dumps({"three_pane_fit_observations": observations}), flush=True)
                return expected
            # The PID witness may move the viewport. Observe the new fit before
            # comparing the same owned PTY again; stable mismatches fail above.
            expected = wait_for(lambda: fitted(previous),
                                f"{label} did not settle after the PID witness")
        raise AssertionError("the fitted viewport kept changing during the PTY witness", observations)

    def fit_persisted():
        # WebKitGTK batches localStorage writes. A matching canvas and PTY
        # can still precede the commit in this fixture's private profile.
        database = data_home / "local.jterm.frame-lab" / "localstorage" / "tauri_localhost_0.localstorage"
        with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
            row = db.execute("SELECT value FROM ItemTable WHERE key=?", ("aether.fit-terminal",)).fetchone()
        return row and row[0] in ("on", b"on", "on".encode("utf-16-le"))

    # Retain a non-default real viewport on the old process and another on
    # the new process. Do not simulate ResizeObserver or change canvas CSS.
    driver.command("POST", "/window/rect", {"width": 1200, "height": 850})
    driver.click("#fit-size")
    before_size = wait_for(lambda: (size if (size := fitted()) == pty_size(identities[2]) else None),
                           "old active pane did not settle before fitted restart")
    wait_for(fit_persisted, "WebKit did not persist Fit before the desktop restart")
    before_window = geometry_receipt(driver, "#active-pane canvas")["inner"]
    prior = [*identities, parked_id]
    passive_sizes = [pty_size(identity) for identity in (identities[0], identities[1], parked_id)]
    driver.close()
    for pid, stamp in prior:
        wait_for(lambda: birth(pid) != stamp, "an old fitted shell survived desktop shutdown")
    driver.open(binary, fit=True)
    assert driver.execute("return document.querySelector('#fit-size').checked;")
    driver.command("POST", "/window/rect", {"width": 900, "height": 690})
    wait_for(lambda: all(a < b for a, b in zip(
        geometry_receipt(driver, "#active-pane canvas").get("inner", before_window), before_window)),
        "new desktop did not use the smaller window")
    wait_for(lambda: state()["restore_layout"], "fitted restart could not find the saved preview")
    driver.click("#restore-local-layout")
    wait_for(lambda: state()["status"] == "Opened 4 fresh shells in the saved layout.",
             "fitted restart did not restore all tabs")
    *tabs, parked = state()["tabs"]
    assert state()["current_tab"] == tabs[2] and state()["writable"]
    settled = wait_for(lambda: fitted(before_size), "new active pane did not adapt to its viewport")
    active_id = write_from_current_tab(driver, owned / "three-fit-active.pid")
    settled = observed_pty_fit(active_id, before_size, settled, "restored active pane")
    wait_for(lambda: state()["draft"] == "", "fitted active shell write still pending")

    # The passive frames report their native geometry before either shell
    # receives focus. Kernel PTY sizes are read after assigning each a PID.
    passive_geometries = [f"{cols}x{rows}" for rows, cols in passive_sizes[:2]]
    wait_for(lambda: driver.execute("""
        return Array.from(document.querySelectorAll('#terminal-panes [data-slot]:not([hidden]) canvas'))
            .filter(node=>node.id.startsWith('preview-canvas-')).map(node=>node.dataset.geometry ?? '');
    """) == passive_geometries, "active Fit changed a passive preview's saved grid")
    driver.click("#focus-preview-pane-1")
    wait_for(lambda: state()["current_tab"] == tabs[0] and state()["writable"],
             "fitted preview could not activate its first peer")
    first_size = wait_for(lambda: fitted(passive_sizes[0]), "new active peer did not fit its own viewport")
    first_id = write_from_current_tab(driver, owned / "three-fit-first.pid")
    first_size = observed_pty_fit(first_id, passive_sizes[0], first_size, "focused first peer")
    assert pty_size(active_id) == settled, "fitting first peer resized the previously active PTY"
    wait_for(lambda: state()["draft"] == "", "fitted peer write still pending")
    # Pause Fit before inspecting B and parked D so their activation does not
    # alter the sizes whose preservation is under test.
    driver.click("#fit-size")
    fresh = [first_id]
    for name, tab, expected in zip(("peer", "parked"), (tabs[1], parked), passive_sizes[1:]):
        if tab == parked:
            # Use the bottom slot to inspect the parked shell. Returning to
            # that bottom shell restores the layout for the close check.
            click_tab(driver, tabs[2], three_pane=True)
        click_tab(driver, tab, three_pane=True)
        identity = write_from_current_tab(driver, owned / f"three-fit-{name}.pid")
        assert pty_size(identity) == expected
        fresh.append(identity)
        wait_for(lambda: state()["draft"] == "", "fitted restart identity receipt still pending")
    assert len(set([*prior, active_id, *fresh])) == 8
    click_tab(driver, tabs[2], three_pane=True)
    print(json.dumps({"case": "AETHER.THREE_PANES.RESTART_WITH_FIT", "backend": "x11",
                      "active_grid_tracks_smaller_native_window": True, "passive_and_parked_sizes_retained": True,
                      "newly_focused_peer_only_refits_itself": True}), flush=True)
    return tabs, parked, [fresh[0], fresh[1], active_id], fresh[2]


def three_pane_setup_state(driver, selector):
    # Use an exact tab comparison in Python; only booleans, counts and
    # fixed control labels are included in the failure receipt.
    return driver.execute("""
        const disabled = id => document.getElementById(id)?.disabled === true;
        const focused = document.activeElement;
        const inputDisabled = disabled('input'), sendDisabled = disabled('send');
        const tab = document.querySelector('#local-tab-list [aria-current]');
        const status = document.getElementById('status')?.textContent ?? '';
        const waiting = ['Wait for the current input request to finish before switching shells.',
                         'Wait for the current shell input before switching tabs.'].includes(status);
        const statusClass = waiting ? 'input-pending' : status === 'Opening shell tab…' ? 'opening' :
            /^Local shell [0-9]+ active[.]$/.test(status) ? 'active' : 'other';
        return {tab: tab?.dataset.epoch ?? null, statusClass,
                activeTabPresent: Boolean(tab && tab.dataset.epoch),
                tabCount: document.querySelectorAll('#local-tab-list button').length,
                writable: !inputDisabled && !sendDisabled, inputDisabled, sendDisabled,
                click: window.aetherThreePaneSetupClick ?? null,
                buttonDisabled: document.querySelector(arguments[0])?.disabled === true,
                retryVisible: document.getElementById('retry-local-tab')?.hidden === false,
                focusedControl: [arguments[0].slice(1), 'ime-input', 'input',
                                 'retry-local-tab'].includes(focused?.id) ? focused.id : null};
    """, [selector])


def open_three_pane_fixture_shell(driver, number, backend, state):
    selector = "#open" if number == 0 else "#new-local-tab"
    before = three_pane_setup_state(driver, selector)
    # Passive capture in this isolated test page only. Keep the original
    # click and wait, and never log session identifiers or terminal data.
    driver.execute("""
        const button = document.querySelector(arguments[0]);
        const taps = window.aetherThreePaneSetupClick = {trusted: 0, other: 0};
        const abort = window.aetherThreePaneSetupAbort = new AbortController();
        button.addEventListener('click', event => {
            const key = event.isTrusted ? 'trusted' : 'other';
            taps[key] = Math.min(2, taps[key] + 1);
        }, {capture: true, signal: abort.signal});
    """, [selector])
    try:
        def ready():
            current = state()
            if number and (not current["writable"] or current["draft"] != ""):
                return False
            return driver.execute("""
                const button = document.querySelector(arguments[0]);
                return Boolean(button && !button.disabled && button.getClientRects().length);
            """, [selector])

        wait_for(ready, f"shell {number} control did not become ready")
        # Scroll the actual control into view, then require the same clipped
        # center WebDriver clicks to hit it before issuing the single action.
        driver.execute("document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'});",
                       [selector])
        def hit_ready():
            if not ready():
                return False
            return driver.execute("""
                const button = document.querySelector(arguments[0]);
                const rect = button.getClientRects()[0];
                if (!rect) return false;
                const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
                const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
                if (!(left < right && top < bottom)) {
                    // Pending focus restoration can move the document after
                    // the initial scroll. Reposition before the next hit test.
                    button.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
                    return false;
                }
                return button.contains(document.elementFromPoint(
                    Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)));
            """, [selector])

        wait_for(hit_ready, f"shell {number} control remained covered")
        driver.click(selector, trace_hit=True)
        def opened():
            current = state()
            return current if (current["writable"] and len(current["tabs"]) == number + 1
                               and str(current["current_tab"]) != str(before["tab"])) else None
        return wait_for(opened, f"shell {number} did not acquire its attachment")["current_tab"]
    except (AssertionError, OSError, ProtocolError):
        try:
            driver.click_hit_receipt(selector, "activation-failure")
            after = three_pane_setup_state(driver, selector)
            changed = after.pop("tab") != before["tab"]
            after.update(beforeCount=before["tabCount"], epochChanged=changed)
            print(json.dumps({"case": "AETHER.THREE_PANES.SETUP_STAGE", "backend": backend,
                              "expectedTabs": number + 1, "receipt": after}), flush=True)
        except (OSError, ProtocolError):
            print(json.dumps({"case": "AETHER.THREE_PANES.SETUP_STAGE", "backend": backend,
                              "expectedTabs": number + 1, "unavailable": True}), flush=True)
        raise
    finally:
        try:
            driver.execute("""
                window.aetherThreePaneSetupAbort?.abort();
                delete window.aetherThreePaneSetupClick;
                delete window.aetherThreePaneSetupAbort;
            """)
        except (OSError, ProtocolError):
            # Preserve the original failure if the fixture window has closed.
            pass


def activate_recovered_three_panes(driver):
    # The initial three-pane exercise covers the pointer. After a reload the
    # Wayland pointer can land on a different control as the toolbar reflows.
    # Open the menu normally and target one Enter at the recovered toggle.
    selector = "#split-three-local"
    driver.element_path(selector)
    wait_for(lambda: driver.execute("""
        const toggle = document.querySelector('#split-three-local');
        return !toggle.hidden && !toggle.disabled && toggle.getClientRects().length > 0 &&
            toggle.getAttribute('aria-pressed') === 'false' &&
            document.querySelector('#terminal-panes').dataset.triple !== 'true';
    """), "recovered three-pane control did not become ready")
    driver.execute("""
        const toggle = document.querySelector('#split-three-local');
        const receipt = window.aetherPartialRestore.activation = {enter:0, click:0, untrusted:0};
        const abort = window.aetherPartialRestore.abort = new AbortController();
        const record = event => {
            if (event.type === 'keydown' && event.key !== 'Enter') return;
            if (!event.isTrusted) receipt.untrusted++;
            else if (event.type === 'keydown') receipt.enter++;
            else receipt.click++;
        };
        for (const kind of ['keydown','click'])
            toggle.addEventListener(kind, record, {capture:true, signal:abort.signal});
    """)
    driver.type(selector, "\ue007")
    activation = driver.execute("""
        window.aetherPartialRestore.abort.abort();
        return window.aetherPartialRestore.activation;
    """)
    assert activation == {"enter": 1, "click": 1, "untrusted": 0}, (
        "expected one trusted Enter and click on the recovered three-pane control", activation)

    def observers_ready():
        state = driver.execute("""
            const save = document.querySelector('#save-recovered-layout');
            return {
                triple: document.querySelector('#terminal-panes').dataset.triple === 'true',
                pressed: document.querySelector('#split-three-local').getAttribute('aria-pressed') === 'true',
                refused: document.querySelector('#status').textContent.startsWith('Three panes unavailable:'),
                unchanged: window.aetherPartialRestore.previous ===
                    localStorage.getItem('aether.local-shell-layout.preview-v1'),
                ready: !save.hidden && !save.disabled
            };
        """)
        assert state["unchanged"], "recovered preview changed before explicit save"
        assert not state["refused"], "recovered three-pane observer setup was refused"
        # toggleTriple publishes the layout synchronously, then waits for
        # set_local_observers before enabling the protected save.
        assert state["triple"] and state["pressed"], "trusted activation did not retain three panes"
        return state["ready"]

    wait_for(observers_ready, "recovered three-pane save did not await observer readiness")


def exercise_three_partial_restore(driver, owned, backend, binary, survivor, *, data_home):
    """A real archive lease refuses the fourth tab, with no test hooks in the app."""
    draft = owned / "partial-restore-must-not-run"
    driver.type("#input", f"printf replayed > {shlex.quote(str(draft))}")
    driver.close()
    wait_for(lambda: birth(survivor[0]) != survivor[1], "old shell survived partial-restore restart")
    driver.open(binary)
    pane_id = "71" * 16
    data_home = data_home.resolve(strict=True)
    assert data_home.is_dir() and data_home.parent == owned.resolve(strict=True), "unowned fixture data directory"
    history_root = data_home / "local.jterm.frame-lab" / "completed-command-panes"
    history_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock_path = history_root / f"{pane_id}.lock"
    lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        seeded = driver.execute("""
            const storage = window.localStorage;
            const modern = storage.getItem('aether.local-shell-layout.v5');
            const legacy = storage.getItem('aether.local-shell-layout');
            const layout = JSON.parse(modern ?? 'null')?.layout;
            if (layout?.version !== 5 || layout.tabs.length !== 3 ||
                !layout.tabs.every(tab => tab.shell === 'plain')) return false;
            const tabs = [...layout.tabs, {...layout.tabs[2], shell:'jsh', paneId:arguments[0]}];
            const source = JSON.stringify([modern, legacy, storage.getItem('aether.split-axis') === 'vertical']);
            const preview = JSON.stringify({version:1, source,
                layout:{version:5, tabs, active:2, split:false, panes:[], triple:[0,1,2]}});
            // This fixture targets the legacy preview restore route. A current
            // tab-group checkpoint takes precedence over that older record.
            storage.removeItem('aether.workspace-tab-groups.v2');
            storage.removeItem('aether.mixed-workspace-layout.v1');
            storage.setItem('aether.local-shell-layout.preview-v1', preview);
            return true;
        """, [pane_id])
        assert seeded, "could not prepare the isolated four-tab restore fixture"
        origin = driver.execute("return performance.timeOrigin;")
        driver.execute("location.reload();")
        wait_for(lambda: opened_page(driver) and driver.execute("return performance.timeOrigin;") != origin
                 and driver.execute(READ)["restore_layout"], "partial restore preview did not reopen")
        driver.execute("""
            const status = document.querySelector('#status');
            const saved = () => localStorage.getItem('aether.local-shell-layout.preview-v1');
            window.aetherPartialRestore = {previous:saved(), modern:localStorage.getItem('aether.local-shell-layout.v5'),
                attempts:0};
            const observer = new MutationObserver(records => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (node.nodeType === Node.TEXT_NODE && node.nodeValue === 'Opening shell tab…')
                            window.aetherPartialRestore.attempts = Math.min(9, window.aetherPartialRestore.attempts + 1);
                    }
                }
            });
            observer.observe(status, {childList:true});
        """)
        driver.click("#restore-local-layout")
        recovered = wait_for(lambda: value if (value := driver.execute(READ))["status"].startswith(
            "Shell layout restore incomplete.") and value["writable"] else None,
            "real archive lease did not leave the restored tabs writable")
        assert "Cannot own completed pane history" in recovered["status"], "restore did not reach the owned archive lease"
        tabs = recovered["tabs"]
        assert len(tabs) == 3 and len(set(tabs)) == 3 and recovered["current_tab"] == tabs[2]
        assert recovered["draft"] == "" and not draft.exists()
        receipt = driver.execute("""
            const result = window.aetherPartialRestore;
            return {attempts:result.attempts,
                    unchanged:result.previous === localStorage.getItem('aether.local-shell-layout.preview-v1')};
        """)
        # Two successful tab opens after the first shell, then one refusal.
        assert receipt == {"attempts": 3, "unchanged": True}, receipt
        activate_recovered_three_panes(driver)
        driver.click("#save-recovered-layout")
        wait_for(lambda: driver.execute("return document.querySelector('#save-recovered-layout').hidden;"),
                 "explicit recovered save did not complete")
        saved = driver.execute("""
            const read = key => localStorage.getItem(key);
            const raw = read('aether.local-shell-layout.preview-v1');
            const layout = JSON.parse(raw)?.layout;
            return {replaced:raw !== window.aetherPartialRestore.previous, tabs:layout?.tabs.length,
                    triple:layout?.triple, active:layout?.active,
                    fallback:window.aetherPartialRestore.modern === read('aether.local-shell-layout.v5')};
        """)
        assert saved == {"replaced": True, "tabs": 3, "triple": [0, 1, 2], "active": 2, "fallback": True}, saved
        assert write_from_current_tab(driver, owned / "partial-recovery-active.pid") != survivor
        assert not draft.exists() and not (history_root / f"{pane_id}.json").exists()
    finally:
        os.close(lock_fd)
    print(json.dumps({"case": "AETHER.THREE_PANES.PARTIAL_RESTORE", "backend": backend,
                      "real_archive_refusal": True, "one_refused_open": True, "trusted_toggle_enter_and_click": True,
                      "saved_only_on_explicit_action": True, "legacy_fallback_unchanged": True,
                      "survivors_writable": True, "no_draft_replay": True}), flush=True)


def exercise_pane_shortcuts(driver, owned, tabs, identities):
    """Cycle inside the visible split, leaving the fourth shell parked."""
    ctrl, shift, alt = "\ue009", "\ue008", "\ue00a"
    page_down, page_up = "\ue00f", "\ue00e"

    def verify(slot, action):
        # Check focus before Send Keys can focus the input on our behalf.
        wait_for(lambda: driver.execute("""
            return document.activeElement?.id === 'ime-input' &&
                !document.querySelector('#input').disabled &&
                document.querySelector('#terminal-panes').dataset.triple === 'true' &&
                document.querySelector('#active-pane').dataset.slot === arguments[0] &&
                document.querySelector('#local-tab-list [aria-current]')?.dataset.epoch === arguments[1];
        """, [str(slot), tabs[slot]]), f"{action} did not focus pane {slot}")
        receipt = owned / f"three-{action}.pid"
        driver.type("#ime-input", f"echo $$ > {shlex.quote(str(receipt))}\ue007")
        identity = wait_for(lambda: receipt.is_file() and receipt.stat().st_size and shell_identity(receipt),
                            f"{action} did not reach a shell")
        assert identity == identities[slot], f"{action} reached the wrong PTY"

    driver.keys(ctrl, alt, page_down)
    verify(0, "next-wrap")
    driver.keys(ctrl, alt, page_up)
    verify(2, "previous-wrap")

    driver.keys(ctrl, shift, "L")
    wait_for(lambda: driver.execute("""
        return document.activeElement?.id === 'terminal-tab-picker-query' &&
            document.querySelector('#terminal-tab-picker-tabs').getAttribute('aria-pressed') === 'true';
    """), "picker did not open in tab scope with a parked tab")
    driver.keys(ctrl, "\ue004")
    wait_for(lambda: driver.execute("""
        return document.querySelector('#terminal-tab-picker-panes').getAttribute('aria-pressed') === 'true' &&
            document.querySelectorAll('#terminal-tab-picker-results button').length === 4;
    """), "Ctrl+Tab did not reveal all four panes")
    # Hide the parked shell. From slot 2, Up highlights slot 1 while the
    # query keeps focus. A native Tab must enter the list there, not at 0.
    driver.type("#terminal-tab-picker-query", "is:split")
    wait_for(lambda: driver.execute("""
        const rows = document.querySelectorAll('#terminal-tab-picker-results button:enabled');
        return rows.length === 3 && rows[2].getAttribute('aria-current') === 'true' &&
            rows[2].dataset.selected === 'true';
    """), "the split picker did not start on the third pane")
    driver.keys("\ue013")  # Up
    wait_for(lambda: driver.execute("""
        return document.activeElement.id === 'terminal-tab-picker-query' &&
            document.querySelectorAll('#terminal-tab-picker-results button:enabled')[1]?.dataset.selected === 'true';
    """), "Up did not highlight the second pane from the query")
    driver.keys("\ue004")  # Tab
    wait_for(lambda: driver.execute("""
        return document.activeElement === document.querySelectorAll('#terminal-tab-picker-results button:enabled')[1] &&
            document.activeElement.dataset.selected === 'true';
    """), "Tab lost the second pane highlighted in the query")
    # Follow the moving result focus, then return to the same draft query.
    for letter, index in (("n", 2), ("p", 1)):
        driver.keys(ctrl, letter)
        wait_for(lambda: driver.execute("""
            const rows = document.querySelectorAll('#terminal-tab-picker-results button:enabled');
            return document.activeElement === rows[arguments[0]] &&
                document.activeElement.dataset.selected === 'true';
        """, [index]), f"Ctrl+{letter} lost the highlighted pane")
    driver.keys(ctrl, "f")
    wait_for(lambda: driver.execute("""
        const field = document.querySelector('#terminal-tab-picker-query');
        return document.activeElement === field && field.value === 'is:split' &&
            field.selectionStart === 0 && field.selectionEnd === field.value.length;
    """), "Ctrl+F did not select the unchanged pane query")
    driver.keys("\ue004")  # Tab
    wait_for(lambda: driver.execute("""
        return document.activeElement === document.querySelectorAll('#terminal-tab-picker-results button:enabled')[1];
    """), "editing the filter lost the chosen pane")
    driver.keys("\ue007")  # Enter
    verify(1, "pane-picker")
    driver.keys(ctrl, shift, alt, "P")
    verify(2, "recent")
    driver.keys(ctrl, shift, alt, "P")
    verify(1, "recent-back")
    driver.keys(ctrl, alt, page_down)
    verify(2, "next")

    # The sidebar shows the selected pane of a tab. Carry a search for
    # another pane straight into the picker, keeping this split intact.
    def focus_filter():
        driver.keys(ctrl, shift, alt, "L")
        wait_for(lambda: driver.execute("return document.activeElement.id === 'terminal-filter'"),
                 "sidebar filter did not take keyboard focus")

    focus_filter()
    query = f"local shell {tabs[1]}"
    driver.type("#terminal-filter", query)
    wait_for(lambda: driver.execute("""
        return !document.querySelector('#workspace-group-tab-list button:not([hidden])') &&
            !document.querySelector('#terminal-filter-panes').hidden;
    """), "search for an inactive peer did not offer all panes")
    driver.keys(ctrl, "\ue007")
    wait_for(lambda: driver.execute("""
        return document.activeElement.id === 'terminal-tab-picker-query' &&
            document.activeElement.value === arguments[0] &&
            document.querySelector('#terminal-tab-picker-panes').getAttribute('aria-pressed') === 'true' &&
            document.querySelectorAll('#terminal-tab-picker-results button').length === 1;
    """, [query]), "the pane picker lost the sidebar filter")
    driver.keys("\ue007")
    verify(1, "sidebar-picker")
    focus_filter()
    driver.keys("\ue00c")
    driver.type("#terminal-filter", "type:local is:split")
    driver.keys("\ue015")
    wait_for(lambda: driver.execute("""
        const rows = document.querySelectorAll('#workspace-group-tab-list button:not([hidden])');
        return rows.length === 1 && rows[0].dataset.filterSelected === 'true';
    """), "the split filter did not exclude the parked tab")
    driver.keys("\ue00c")
    driver.keys("\ue00c")
    wait_for(lambda: driver.execute("return document.activeElement.id === 'ime-input'"),
             "Escape did not return to the live terminal")
    driver.keys(ctrl, alt, page_down)
    verify(2, "sidebar-return")


def exercise_three_shells(driver, owned, backend, binary, *, data_home):
    """Three real PTYs, two independently updated passive canvases and one writer."""
    assert driver.execute("return document.querySelector('#split-three-local').hidden;")
    origin = driver.execute("return performance.timeOrigin;")
    driver.execute("localStorage.setItem('aether.preview-three-panes', '1'); location.reload();")
    wait_for(lambda: opened_page(driver) and driver.execute("return performance.timeOrigin;") != origin,
             "private three-pane preview did not reload")
    def state():
        return driver.execute(READ)

    def pane_pixels():
        return driver.execute("""
          const panes = document.querySelector('#terminal-panes');
          if (panes.dataset.triple !== 'true') return null;
          return Array.from(panes.querySelectorAll('[data-slot]:not([hidden])'))
            .sort((a,b)=>Number(a.dataset.slot)-Number(b.dataset.slot))
            .map(pane => Array.from(pane.querySelector('canvas').getContext('2d')
              .getImageData(2,2,1,1).data));
        """)

    def tty_size(path):
        driver.type("#input", f"stty size > {shlex.quote(str(path))}")
        driver.click("#send")
        return wait_for(lambda: path.read_text().strip() if path.is_file() else None,
                        "active PTY did not report its size")

    colors = [[202, 22, 42, 255], [26, 62, 215, 255], [33, 180, 53, 255]]
    updates = [[112, 20, 181, 255], [12, 171, 153, 255]]
    gate = owned / "preview-output-gate"
    identities, tabs, tty_sizes = [], [], []
    for number, color in enumerate(colors):
        open_three_pane_fixture_shell(driver, number, backend, state)
        tabs.append(state()["current_tab"])
        identities.append(write_from_current_tab(driver, owned / f"three-{number}.pid", color))
        wait_for(lambda: state()["draft"] == "" and state()["pixel"] == color,
                 f"shell {number} did not paint its own color")
        if number < 2:
            r, g, b, _ = updates[number]
            # No busy producer, fixed wait bound, no stdin access.
            cmd = (f"(for i in $(seq 1 450); do "
                   f"if test -e {shlex.quote(str(gate))}; then "
                   f"printf '\\033[H\\033[48;2;{r};{g};{b}m%20s\\033[0m' ''; "
                   f"break; fi; sleep 0.1; done) </dev/null &")
            ready = owned / f"three-{number}-armed"
            cmd += f" : > {shlex.quote(str(ready))}"
            driver.type("#input", cmd)
            driver.click("#send")
            wait_for(lambda: ready.is_file() and state()["draft"] == "",
                     f"shell {number} did not arm passive output")
            # Intermediate process text may move the cursor; redraw the marker at row one.
            assert write_from_current_tab(driver, owned / f"three-{number}-redraw.pid",
                                          color) == identities[number]
            wait_for(lambda: state()["draft"] == "" and state()["pixel"] == color,
                     "producer altered the baseline marker")
        tty_sizes.append(tty_size(owned / f"three-{number}-size"))
        assert re.fullmatch(r"[1-9][0-9]* [1-9][0-9]*", tty_sizes[-1])
        wait_for(lambda: state()["draft"] == "", "initial size receipt still pending")
    assert len({pid for pid, _ in identities}) == 3
    assert all(stamp is not None for _, stamp in identities)
    driver.click("#split-three-local", trace_hit=True)
    try:
        wait_for(lambda: pane_pixels() == colors,
                 "three visible native panes did not show their separate PTY pixels")
    except AssertionError:
        with contextlib.suppress(OSError, ProtocolError):
            layout = driver.execute("""
              const panes = document.querySelector('#terminal-panes');
              const split = document.querySelector('#split-three-local');
              return {triple: panes?.dataset.triple, disabled: split?.disabled, hidden: split?.hidden,
                slots: Array.from(panes.querySelectorAll('[data-slot]:not([hidden])'), pane => pane.dataset.slot)};
            """)
            print(json.dumps({"case": "AETHER.THREE_PANES.PIXEL_FAILURE", "layout": layout,
                              "expected": colors, "observed": pane_pixels()}), flush=True)
        raise
    boxes = driver.execute("""
      return Array.from(document.querySelectorAll('#terminal-panes > [data-slot]:not([hidden])'))
        .sort((a,b)=>Number(a.dataset.slot)-Number(b.dataset.slot))
        .map(node=>{const r=node.getBoundingClientRect(); return [r.left,r.top,r.right,r.bottom];});
    """)
    assert len(boxes) == 3 and all(left < right and top < bottom for left, top, right, bottom in boxes)
    assert boxes[0][2] < boxes[1][0] == boxes[2][0] and boxes[1][3] < boxes[2][1]
    gate.touch()
    wait_for(lambda: pane_pixels() == [*updates, colors[2]],
             "two passive PTYs did not update independently under the active shell")
    assert state()["current_tab"] == tabs[2]
    assert tty_sizes[2] != "12 84"
    for selector, value in [("#cols", "84"), ("#rows", "12")]:
        driver.clear(selector)
        driver.type(selector, value)
    driver.click("#resize")
    wait_for(lambda: state()["cursor"].startswith("84 × 12"), "resize did not reach the third owned PTY")
    assert tty_size(owned / "three-2-resized") == "12 84"
    wait_for(lambda: state()["draft"] == "", "resize receipt still pending")
    for position in (0, 1):
        # The input and resize controls above can vertically scroll the page.
        # Bring the terminal back into view for the real click, as for tabs.
        driver.execute("document.body.scrollTop = 0;")
        driver.click("#focus-preview-pane-1", trace_hit=True)
        wait_for(lambda: state()["current_tab"] == tabs[position] and
                         state()["focused"] == "ime-input" and state()["writable"],
                 f"preview {position} did not return focus to its own input")
        assert write_from_current_tab(driver, owned / f"three-{position}-return.pid") == identities[position]
        wait_for(lambda: state()["draft"] == "", "active input still pending")
        assert tty_size(owned / f"three-{position}-retained-size") == tty_sizes[position]
        wait_for(lambda: state()["draft"] == "", "retained size receipt still pending")
    click_tab(driver, tabs[2], three_pane=True)
    assert write_from_current_tab(driver, owned / "three-2-return.pid") == identities[2]
    print(json.dumps({"case": "AETHER.THREE_PANES.CANVAS_AND_INPUT", "backend": backend,
                      "three_distinct_live_ptys": True, "two_passive_canvases_update": True,
                      "preview_focus_and_exact_pty_identity": True,
                      "active_resize_leaves_passive_ptys_unchanged": True}), flush=True)

    # Opening a fourth shell temporarily replaces the active leaf. Selecting
    # C again parks D outside the three-pane layout before the close.
    parked = open_three_pane_fixture_shell(driver, 3, backend, state)
    assert parked not in tabs
    parked_id = write_from_current_tab(driver, owned / "three-parked.pid")
    wait_for(lambda: state()["draft"] == "", "parked shell receipt still pending")
    click_tab(driver, tabs[2], three_pane=True)
    wait_for(lambda: state()["current_tab"] == tabs[2] and state()["writable"] and
             driver.execute("return document.querySelector('#terminal-panes').dataset.triple;") == "true",
             "third shell did not return to its preview slot")
    exercise_pane_shortcuts(driver, owned, tabs, identities)
    assert parked in state()["tabs"] and birth(parked_id[0]) == parked_id[1]
    print(json.dumps({"case": "AETHER.THREE_PANES.KEYBOARD_FOCUS", "backend": backend,
                      "wrapped_both_directions": True, "picker_and_recent_toggle": True,
                      "original_pty_identity_and_focus": True, "parked_pty_retained": True}), flush=True)
    # Use actual WebDriver pointer + key input to pick a directional action,
    # and have the selected shell attest its identity after each hop.
    for direction, slot in (("up", 1), ("left", 0), ("right", 1), ("down", 2)):
        driver.execute("document.body.scrollTop = 0;")
        driver.click("#command-palette-open")
        wait_for(lambda: state()["focused"] == "command-palette-query",
                 "directional action did not focus the command palette")
        driver.type("#command-palette-query", f"focus pane {direction}\ue007")
        wait_for(lambda: state()["current_tab"] == tabs[slot] and
                         state()["focused"] == "ime-input" and state()["writable"],
                 f"directional {direction} did not activate the expected visible PTY")
        assert write_from_current_tab(driver, owned / f"three-direction-{direction}.pid") == identities[slot]
        wait_for(lambda: state()["draft"] == "", "directional input receipt still pending")
    assert parked in state()["tabs"] and birth(parked_id[0]) == parked_id[1]
    print(json.dumps({"case": "AETHER.THREE_PANES.DIRECTIONAL_FOCUS", "backend": backend,
                      "four_palette_directions": True, "visible_pty_identity_and_focus": True,
                      "parked_pty_retained": True}), flush=True)
    left, top, bottom = [f'#terminal-panes > [data-slot="{slot}"]' for slot in range(3)]
    prior = [*identities, parked_id]
    assert not driver.execute("return document.querySelector('#fit-size').checked;")
    before = state()
    before_sizes = [pty_size(identity) for identity in prior]
    assert before_sizes[2] == (12, 84) and before["cursor"].startswith("84 × 12 cells")
    set_split_balance_with_keys(driver, left, top, 61)
    set_split_balance_with_keys(driver, top, bottom, 40, control="#split-stack-balance", axis="height")
    after = state()
    assert after["current_tab"] == before["current_tab"] == tabs[2] and after["writable"]
    assert after["draft"] == before["draft"] == ""
    # The shell may finish painting its prompt after acknowledging the last
    # write. Check the actual PTY grid, not the cursor position inside it.
    assert after["cursor"].startswith("84 × 12 cells"), after["cursor"]
    after_sizes = [pty_size(identity) for identity in prior]
    assert after_sizes == before_sizes, {"before": before_sizes, "after": after_sizes}
    print(json.dumps({"case": "AETHER.THREE_PANES.KEYBOARD_BALANCE", "backend": backend,
                      "left_share": 61, "top_right_share": 40, "owner_and_parked_retained": True,
                      "owned_pty_grids_unchanged_with_fit_off": True}), flush=True)

    driver.execute("document.body.scrollTop = 0;")
    for points, expected_left, expected_top in ((5, 66, 45), (-5, 61, 40)):
        drag_pane_divider(driver, "#pane-divider", points)
        left_pointer = split_balance(driver, left, top)
        assert left_pointer["share"] == expected_left and abs(left_pointer["geometry"] - expected_left) < 1
        drag_pane_divider(driver, "#pane-stack-divider", points, rows=True)
        top_pointer = split_balance(driver, top, bottom, control="#split-stack-balance", axis="height")
        assert top_pointer["share"] == expected_top and abs(top_pointer["geometry"] - expected_top) < 1
        assert split_balance(driver, left, top) == left_pointer
        assert state()["current_tab"] == tabs[2] and state()["writable"]
        assert [pty_size(identity) for identity in prior] == before_sizes
    print(json.dumps({"case": "AETHER.THREE_PANES.POINTER_DIVIDERS", "backend": backend,
                      "measured_left_and_top_from": [61, 40], "to": [66, 45],
                      "back": [61, 40], "all_four_pty_grids_and_writer_retained": True}), flush=True)

    def visible_pane_boxes():
        return driver.execute("""
          return Array.from(document.querySelectorAll('#terminal-panes > section:not([hidden])'))
            .filter(pane => pane.getClientRects().length > 0)
            .map(pane => {
              const rect = pane.getBoundingClientRect();
              return [pane.id, rect.width, rect.height];
            });
        """)

    driver.execute("document.body.scrollTop = 0;")
    tiled = visible_pane_boxes()
    assert len(tiled) == 3
    _, width, height = next(box for box in tiled if box[0] == "active-pane")
    driver.click("#maximize-active-pane", trace_hit=True)
    maximized = wait_for(lambda: boxes if len(boxes := visible_pane_boxes()) == 1 else None,
                         "maximizing did not show exactly one native pane")
    assert maximized[0][0] == "active-pane" and maximized[0][1] > width and maximized[0][2] > height
    assert state()["current_tab"] == tabs[2] and state()["writable"]
    assert [pty_size(identity) for identity in prior] == before_sizes
    driver.click("#maximize-active-pane", trace_hit=True)
    wait_for(lambda: visible_pane_boxes() == tiled, "restore did not return the exact pane geometry")
    assert state()["current_tab"] == tabs[2] and state()["writable"]
    assert [pty_size(identity) for identity in prior] == before_sizes
    print(json.dumps({"case": "AETHER.THREE_PANES.MAXIMIZE_RESTORE", "backend": backend,
                      "active_view_enlarged": True, "original_boxes_restored": True,
                      "all_four_pty_grids_and_writer_retained": True}), flush=True)

    forbidden = owned / "three-restore-must-not-run"
    driver.type("#input", f"printf replayed > {shlex.quote(str(forbidden))}")
    driver.close()
    for pid, stamp in prior:
        wait_for(lambda: birth(pid) != stamp, "old three-pane PTY survived desktop shutdown")
    driver.open(binary)
    wait_for(lambda: state()["restore_layout"], "three-pane restore was not offered after reopening")
    assert not state()["tabs"] and not state()["writable"], "reopening started shells before explicit restore"
    driver.click("#restore-local-layout")
    wait_for(lambda: state()["status"] == "Opened 4 fresh shells in the saved layout.",
             "three-pane restoration did not complete")
    restored = state()
    *tabs, parked = restored["tabs"]
    assert restored["writable"] and restored["current_tab"] == tabs[2]
    assert restored["draft"] == "" and not forbidden.exists(), "three-pane restore replayed a draft"
    assert restored["cursor"].startswith("84 × 12"), "third pane's saved terminal size was lost"
    left_balance = split_balance(driver, left, top)
    stack_balance = split_balance(driver, top, bottom, control="#split-stack-balance", axis="height")
    assert left_balance["share"] == 61 and abs(left_balance["geometry"] - 61) < 1, left_balance
    assert stack_balance["share"] == 40 and abs(stack_balance["geometry"] - 40) < 1, stack_balance
    visible = driver.execute("""
       const panes = document.querySelector('#terminal-panes');
       if (panes.dataset.triple !== 'true') return null;
       return Array.from(panes.querySelectorAll('[data-slot]:not([hidden])'))
         .sort((a,b)=>Number(a.dataset.slot)-Number(b.dataset.slot))
         .map(pane=>pane.querySelector('button[id^="focus-preview"]')?.textContent ??
                     'Focus Shell '+document.querySelector('#local-tab-list [aria-current]').dataset.epoch);
    """)
    assert visible == [f"Focus Shell {tab}" for tab in tabs], "restored slots included the parked tab"
    fresh = []
    for number, tab in enumerate([*tabs, parked]):
        click_tab(driver, tab, three_pane=True, phase="restored-identity-loop")
        assert state()["draft"] == ""
        fresh.append(write_from_current_tab(driver, owned / f"three-restored-{number}.pid"))
        wait_for(lambda: state()["draft"] == "", "restored shell command still pending")
    assert len(set([*prior, *fresh])) == 8 and not forbidden.exists()
    identities, parked_id = fresh[:3], fresh[3]
    click_tab(driver, tabs[2], three_pane=True, phase="return-from-restored-parked")
    print(json.dumps({"case": "AETHER.THREE_PANES.RESTART_LAYOUT", "backend": backend,
                      "fresh_shells_after_explicit_restore": True, "visible_order_and_parked_tab_preserved": True,
                      "saved_active_size_and_draft_boundary_preserved": True,
                      "measured_restored_left_share": left_balance["share"],
                      "measured_restored_top_right_share": stack_balance["share"]}), flush=True)

    if backend == "x11":
        tabs, parked, identities, parked_id = exercise_three_restore_fit_x11(
            driver, owned, binary, tabs, parked, identities, parked_id, data_home=data_home)

    driver.close_terminal()
    wait_for(lambda: state()["current_tab"] == tabs[1] and state()["writable"] and
             state()["split"] == "right" and set(state()["tabs"]) == {tabs[0], tabs[1], parked},
             "closing the bottom leaf did not retain the horizontal split and parked tab")
    assert write_from_current_tab(driver, owned / "three-closed-focus.pid") == identities[1]
    wait_for(lambda: state()["draft"] == "", "close fallback shell receipt still pending")
    # Close is in Session controls below the terminal, which click() opens
    # and scrolls to. Reveal the upper pane controls before sending a real
    # WebDriver click. On the compact window, centering alone can leave the
    # peer button underneath the sticky app header.
    driver.execute("document.body.scrollTop = 0;")
    driver.click("#focus-peer-pane", trace_hit=True)
    wait_for(lambda: state()["current_tab"] == tabs[0] and state()["writable"] and state()["split"] == "left",
             "surviving peer did not remain focusable")
    assert write_from_current_tab(driver, owned / "three-closed-peer.pid") == identities[0]
    wait_for(lambda: state()["draft"] == "", "close peer receipt still pending")
    click_tab(driver, parked, three_pane=True)
    assert write_from_current_tab(driver, owned / "three-closed-parked.pid") == parked_id
    print(json.dumps({"case": "AETHER.THREE_PANES.CLOSE_SURVIVORS", "backend": backend,
                      "horizontal_split_preserved": True,
                      "survivors_and_parked_pty_identity_preserved": True,
                      "focus_after_close_stays_in_split": True}), flush=True)
    exercise_three_partial_restore(driver, owned, backend, binary, parked_id, data_home=data_home)


def select_vim9(launch, env, explicit=None, caller_path=None):
    """Probe candidates in the same private environment that launches the editor."""
    candidates = [explicit] if explicit else [
        Path(directory or os.curdir).absolute() / "vim"
        for directory in (caller_path if caller_path is not None else os.environ.get("PATH", "")).split(os.pathsep)
    ]
    link = launch / "vim"
    failures, seen = [], set()
    for candidate in candidates:
        candidate = Path(candidate).absolute()
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            continue
        resolved = candidate.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        link.unlink(missing_ok=True)
        link.symlink_to(resolved)
        try:
            result = subprocess.run([str(resolved), "--version"], env=env, cwd=launch.parent,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, errors="replace", timeout=5)
            output = result.stdout
            version = re.search(r"VIM - Vi IMproved (\d+)\.(\d+)", output)
            missing = [feature for feature in ("eval", "channel", "job", "timers")
                       if not re.search(r"(?<!\S)\+" + feature + r"(?=\s|$)", output)]
            if result.returncode == 0 and version and int(version[1]) >= 9 and not missing:
                print(f"Native fixture using {version[0]} at {resolved}", flush=True)
                return resolved
            actual = output.splitlines()[0] if output.splitlines() else "no version output"
            detail = f"{actual}. Exit code {result.returncode}"
            if missing:
                detail += ". Missing " + ", ".join("+" + feature for feature in missing)
        except (OSError, subprocess.TimeoutExpired) as error:
            detail = str(error)
        failures.append(f"{candidate}: {detail}")
    link.unlink(missing_ok=True)
    mode = f"explicit --vim-binary {explicit}" if explicit else "caller PATH"
    raise RuntimeError(f"No compatible Vim 9 from {mode} in the fixture child environment. "
                       + " | ".join(failures[:8])
                       + ". Supply --vim-binary with Vim >=9 and +eval +channel +job +timers")


def run(binary, jsh, workspace, api, native, notebook=False, output_review=False, vim9=False,
        inline_graphics_only=False, history_graphics_only=False, workspace_only=False, backend="x11",
        vim_binary=None, workflow_only=False, shell_chrome_only=False, three_shells_only=False, family_probe=None,
        channel_drag_only=False, native_task_only=False, native_device_runner=None, ide_launch=None,
        inline_history_only=False):
    executable = shutil.which("WebKitWebDriver")
    if not executable:
        raise RuntimeError("run with official WebKitWebDriver")
    if backend == "wayland":
        display = os.environ.get("WAYLAND_DISPLAY")
        if not display:
            raise RuntimeError("run with a private Wayland compositor")
        socket_path = Path(os.environ.get("XDG_RUNTIME_DIR", "")) / display
        if not socket_path.is_absolute() or not socket_path.is_socket():
            raise RuntimeError("WAYLAND_DISPLAY must identify the private compositor socket")
        connection = {"WAYLAND_DISPLAY": str(socket_path)}
    else:
        if not os.environ.get("DISPLAY") or not os.environ.get("XAUTHORITY"):
            raise RuntimeError("run with authenticated Xvfb")
        connection = {name: os.environ[name] for name in ("DISPLAY", "XAUTHORITY")}
    with tempfile.TemporaryDirectory(prefix="aether-native-two-") as scratch:
        owned = Path(scratch)
        env = {name: os.environ[name] for name in ("DBUS_SESSION_BUS_ADDRESS", "GDK_SCALE")
               if name in os.environ}
        env.update(connection)
        env.update({"HOME": scratch, "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8",
                    "GDK_BACKEND": backend, "LIBGL_ALWAYS_SOFTWARE": "1",
                    "AETHER_AGENT_WORKSPACE": "0", "AETHER_STARTUP": "welcome", "TAURI_WEBVIEW_AUTOMATION": "true"})
        if jsh or workspace or workspace_only or native or vim9 or family_probe:
            launch = owned / "bin"
            launch.mkdir()
            env["PATH"] = f"{launch}:/usr/bin:/bin"
        if family_probe:
            # Neovim needs a file-backed terminfo entry. Exercise the exact
            # sibling helper without modifying the runner's system database.
            helper = binary.resolve().with_name("aether-terminal-host")
            if helper.is_file():
                entry = owned / "terminfo/j/jterm-256color"
                entry.parent.mkdir(parents=True)
                data = subprocess.check_output([helper, "terminfo"], timeout=10)
                if not data:
                    raise RuntimeError("empty terminal description from the test helper")
                entry.write_bytes(data)
                env["TERMINFO_DIRS"] = f"{entry.parent.parent}:"
            for name in ("less", "nvim", "htop", "tmux"):
                if not shutil.which(name, path=env["PATH"]) and (tool := shutil.which(name)):
                    (launch / name).symlink_to(Path(tool).absolute())
        if jsh:
            (launch / "jsh").symlink_to(jsh)
        if jsh and not vim9:
            (launch / "vim").symlink_to(vim_binary or Path(shutil.which("vim")).resolve())
        if vim9:
            (launch / "rg").symlink_to(Path(shutil.which("rg")).resolve())
        transcripts = prepare_workspace(owned, env, launch) if workspace or workspace_only else None
        native_fixture = prepare_native_task(owned, env, launch) if native else None
        if api and not workspace:
            env["JTERM_WORKSPACE_STATE_DIR"] = str(owned / "workspace")
        for name in ("CACHE", "CONFIG", "DATA", "RUNTIME", "STATE"):
            path = owned / name.lower()
            path.mkdir(mode=0o700)
            env["XDG_RUNTIME_DIR" if name == "RUNTIME" else f"XDG_{name}_HOME"] = str(path)
        if jsh:
            prepare_workflows(owned, env)
        if vim9:
            address = private_accessibility_address()
            os.environ["AT_SPI_BUS_ADDRESS"] = env["AT_SPI_BUS_ADDRESS"] = address
        if output_review:
            (owned / "Downloads").mkdir()
            (Path(env["XDG_CONFIG_HOME"]) / "user-dirs.dirs").write_text(
                'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n')
        prepare_hyperlink_handler(owned, env)
        if vim9:
            select_vim9(launch, env, vim_binary)
        if ide_launch:
            project = owned / "Vim Project 文"
            project.mkdir()
            (project / "Makefile").touch()
            (project / "first.rs").write_text("fn main() {}\n")
            target = project if ide_launch == "project" else project / "sample 中文.txt"
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        driver = Driver(port)
        with (owned / "driver.log").open("wb") as log, (
            api_provider(env) if api else contextlib.nullcontext()
        ) as fixture:
            child = subprocess.Popen([executable, "--host=127.0.0.1", f"--port={port}"],
                                     env=env, cwd=owned, stdout=log, stderr=subprocess.STDOUT,
                                     start_new_session=True)
            try:
                def ready():
                    if child.poll() is not None:
                        raise RuntimeError("WebKitWebDriver exited before readiness")
                    try:
                        return driver.request("GET", "/status", timeout=1).get("ready")
                    except OSError:
                        return False
                wait_for(ready, "loopback WebKitWebDriver not ready")
                if ide_launch:
                    driver.open(binary, fit=True, arguments=["--ide", str(target.relative_to(owned))])
                    exercise_ide_launch(driver, target)
                    return
                driver.open(binary, fit=shell_chrome_only)
                wait_for(lambda: opened_page(driver), "embedded Aether tauri: page did not load")
                if channel_drag_only:
                    exercise_channel_drag(driver, owned)
                    return
                if three_shells_only:
                    exercise_three_shells(driver, owned, backend, binary, data_home=Path(env["XDG_DATA_HOME"]))
                    return
                if shell_chrome_only:
                    exercise_terminal_shell(driver, owned, family_probe)
                    return
                if workspace_only:
                    exercise_workspace(driver, owned, binary, env, transcripts)
                    return
                if native_task_only:
                    exercise_native_task(driver, owned, binary, env, native_fixture, native_device_runner)
                    return
                if workflow_only:
                    results = exercise_terminal_workflows(driver, owned, verify_bookmarks=False)
                    binary_hash = hashlib.sha256()
                    with binary.open("rb") as artifact:
                        for chunk in iter(lambda: artifact.read(1024 * 1024), b""):
                            binary_hash.update(chunk)
                    print(json.dumps({"case": "PRODUCT.WORKFLOW.001.NATIVE.001", "result": "passed",
                                      "backend": backend, "binary_sha256": binary_hash.hexdigest(), **results}), flush=True)
                    return
                if inline_graphics_only:
                    exercise_inline_graphics(driver, owned)
                    return
                if history_graphics_only:
                    exercise_history_graphics(driver, owned)
                    return
                if inline_history_only:
                    exercise_inline_history(driver, owned)
                    return
                exercise(driver, owned)
                exercise_hyperlinks(driver, owned)
                exercise_keyboard(driver, owned)
                exercise_keyboard(driver, owned, events=True)
                exercise_height_shrink(driver)
                exercise_renderer_reload(driver, owned)
                exercise_restart(driver, owned, binary, integrated=jsh is not None)
                if jsh:
                    exercise_command_blocks(driver, owned, output_review)
                    exercise_terminal_chat(driver, owned)
                    print(json.dumps(exercise_terminal_workflows(driver, owned)), flush=True)
                if workspace:
                    exercise_workspace(driver, owned, binary, env, transcripts)
                if api:
                    exercise_api_chat(driver, owned, binary, env, fixture)
                if native:
                    exercise_native_task(driver, owned, binary, env, native_fixture, native_device_runner)
                if notebook:
                    exercise_notebook(driver, owned)
                if vim9:
                    exercise_vim9_workbench(driver, owned)
            except Exception:
                with (owned / "driver.log").open("rb") as tail:
                    tail.seek(max(0, tail.seek(0, 2) - 4096))
                    print(tail.read().decode("utf-8", errors="replace"))
                raise
            finally:
                try:
                    driver.close()
                finally:
                    stop_driver(child)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, help="exact built tauri-terminal-lab executable")
    parser.add_argument("--jsh", type=Path, help="installed jsh for the command-block, Terminal Chat and workflow journeys")
    parser.add_argument("--workspace", action="store_true", help="include the isolated shared Workspace host and CLI PTY journey")
    parser.add_argument("--workspace-only", action="store_true", help="run the isolated Workspace CLI journey by itself")
    parser.add_argument("--workflow-only", action="store_true", help="run the isolated Workflow journey by itself")
    parser.add_argument("--backend", choices=("x11", "wayland"), default="x11", help="display backend for standalone journeys")
    parser.add_argument("--api-chat", action="store_true", help="include the isolated local streaming API conversation")
    parser.add_argument("--native-task", action="store_true", help="include the isolated scoped native Codex task and approval")
    parser.add_argument("--native-task-only", action="store_true", help="run the isolated native task journey by itself")
    parser.add_argument("--native-device-runner", type=Path, help="optional owned test driver for handoff while the GUI is closed")
    parser.add_argument("--notebook", action="store_true", help="include native file selection and a supervised notebook run/stop")
    parser.add_argument("--output-review", action="store_true", help="compare and export actual local jsh outputs after eviction")
    parser.add_argument("--vim9", action="store_true", help="open an actual local workbench and edit/save through Vim and its fallback PTY")
    parser.add_argument("--ide-only", action="store_true", help="test explicit project and file startup, edits and reload")
    parser.add_argument("--vim-binary", type=Path, help="exact Vim executable for an isolated native fixture")
    parser.add_argument("--inline-graphics-only", action="store_true", help="exercise real PTY image rendering and reconnect")
    parser.add_argument("--history-graphics-only", action="store_true", help="exercise projected history rendering and selection")
    parser.add_argument("--inline-history-only", action="store_true", help="verify inline scrollback across two active PTYs")
    parser.add_argument("--family-probe", nargs=2, type=Path, metavar=("SCRIPT", "REPORT"),
                        help="run the pinned core application probe inside the live Aether PTY")
    parser.add_argument("--channel-drag-only", action="store_true",
                        help="exercise alternate drag recovery in a fresh native Channel session")
    parser.add_argument("--shell-chrome-only", action="store_true", help="exercise the native terminal controls and shortcuts")
    parser.add_argument("--three-shells-only", action="store_true", help="verify three native PTYs and two passive canvases")
    args = parser.parse_args()
    if args.native_device_runner:
        args.native_device_runner = args.native_device_runner.resolve(strict=True)
        if not args.native_task_only or not args.native_device_runner.is_file() or not os.access(args.native_device_runner, os.X_OK):
            parser.error("--native-device-runner requires --native-task-only and an executable driver")
    if not args.binary.is_absolute() or args.binary.is_symlink() or not args.binary.is_file() or not os.access(args.binary, os.X_OK):
        parser.error("an absolute regular executable is required")
    if args.jsh and (not args.jsh.is_absolute() or not args.jsh.is_file() or not os.access(args.jsh, os.X_OK)
                     or not (args.vim_binary or shutil.which("vim"))):
        parser.error("--jsh requires an absolute installed jsh executable and Vim")
    if args.family_probe and (not args.shell_chrome_only or not args.family_probe[0].is_file()
                              or args.family_probe[1].exists()):
        parser.error("--family-probe requires --shell-chrome-only, the core script and a fresh output path")
    if args.output_review and not args.jsh:
        parser.error("--output-review requires --jsh")
    if args.workflow_only and (not args.jsh or args.workspace_only):
        parser.error("--workflow-only requires --jsh and a standalone run")
    if args.vim_binary and (not args.vim_binary.is_absolute() or not args.vim_binary.is_file()
                            or not os.access(args.vim_binary, os.X_OK)):
        parser.error("--vim-binary requires an absolute executable path")
    if (args.vim9 or args.ide_only) and (not (args.vim_binary or shutil.which("vim"))
                      or any(not shutil.which(tool) for tool in ("rg", "xdotool"))):
        parser.error("--vim9 requires Vim 9, ripgrep and xdotool")
    if args.backend == "wayland" and not (args.workspace_only or args.workflow_only or args.three_shells_only
                                          or args.native_task_only or args.inline_history_only):
        parser.error("--backend wayland requires a standalone journey")
    signal.signal(signal.SIGTERM, interrupted)
    if args.ide_only:
        for target in ("project", "file"):
            run(args.binary, None, False, False, False, vim9=True, ide_launch=target,
                vim_binary=args.vim_binary.resolve() if args.vim_binary else None)
        raise SystemExit(0)
    run(args.binary, args.jsh, args.workspace, args.api_chat, args.native_task or args.native_task_only, args.notebook,
        args.output_review, args.vim9, args.inline_graphics_only, args.history_graphics_only,
        workspace_only=args.workspace_only, backend=args.backend,
        vim_binary=args.vim_binary.resolve() if args.vim_binary else None, workflow_only=args.workflow_only,
        shell_chrome_only=args.shell_chrome_only, three_shells_only=args.three_shells_only, family_probe=args.family_probe,
        channel_drag_only=args.channel_drag_only, native_task_only=args.native_task_only,
        native_device_runner=args.native_device_runner, inline_history_only=args.inline_history_only)
