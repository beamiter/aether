#!/usr/bin/env python3
"""Exercise large command history and repeated output matches in the real Aether WebView."""
import json
import os
from pathlib import Path
import runpy
import shlex
import subprocess
import time

BLOCK = runpy.run_path(str(Path(__file__).with_name("test-command-block-search-webkit.py")))
wait = BLOCK["wait"]


def record(index):
    return {
        "command": f"printf 'ampneedle 中文 {index:04d} " + ("x" * 1120) + "'",
        "cwd": f"/tmp/history-set/{index:04d}/menu",
        "exit_code": index % 3,
        "end_time_ms": 1700000000000 + index,
    }


# Observe the real keyboard, DOM and IPC. Only collect timings, counts and
# identifiers, never the history catalog or captured output.
INSTRUMENT = """
const get = id => document.getElementById(id);
window.startSample = () => {
    window.sample = {keys:0, edits:0, reads:0, scans:0, inserted:0,
                     blockAttributes:0, maxFrameGapMs:0};
};
for (const name of ['keydown', 'input']) {
    window.addEventListener(name, event => {
        const sample = window.sample;
        if (!sample || !event.isTrusted) return;
        sample.start ??= performance.now();
        if (name === 'input') sample.edits++;
        else sample.keys++;
        if (sample.navigation && name === 'keydown' && event.target === get('command-history-query') &&
            get('command-history-results').getAttribute('aria-busy') === 'true' &&
            ['ArrowDown', 'F4'].includes(event.key)) sample.navigation.push(event.key);
    }, true);
}
const observer = new MutationObserver(records => {
    const sample = window.sample;
    if (!sample?.keys) return;
    for (const row of records) {
        if (row.type === 'attributes') {
            sample.blockAttributes++;
            continue;
        }
        if (row.target.tagName === 'UL') sample.inserted += row.addedNodes.length;
        sample.lastChangeMs = performance.now() - sample.start;
    }
});
observer.observe(get('command-blocks'), {attributes:true, subtree:true});
for (const id of ['command-history-status', 'command-history-results',
                  'command-block-search-status', 'command-block-matches']) {
    observer.observe(get(id), {childList:true});
}
function frame() {
    const sample = window.sample;
    if (sample?.keys) {
        const now = performance.now();
        sample.maxFrameGapMs = Math.max(sample.maxFrameGapMs, now - (sample.lastFrame ?? sample.start));
        sample.lastFrame = now;
    }
    requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
const original = window.fetch.bind(window);
window.fetch = (url, options) => {
    const sample = window.sample;
    if (sample && String(url).endsWith('/read_command_history')) {
        sample.reads++;
        if (sample.navigation) {
            return original(url, options).then(reply => new Promise(resolve => {
                window.releaseHistory = () => resolve(reply);
            }));
        }
    }
    if (sample?.navigation && String(url).endsWith('/insert_command_history')) sample.inserts++;
    if (sample && String(url).endsWith('/search_local_blocks')) sample.scans++;
    return original(url, options);
};
"""

STATE = """
const get = id => document.getElementById(id);
const history = get('command-history').open;
const list = get(history ? 'command-history-results' : 'command-block-matches');
const selected = list.querySelector('button[aria-current="true"]');
const output = document.querySelector('#command-block-list details[open] textarea[data-search-hit]');
const box = list.getBoundingClientRect(), row = selected?.getBoundingClientRect();
return {
    history, status:get(history ? 'command-history-status' : 'command-block-search-status').textContent,
    query:get(history ? 'command-history-query' : 'command-block-query').value,
    focused:document.activeElement?.id, count:list.children.length,
    index:selected ? Array.from(list.children).indexOf(selected.parentElement) + 1 : 0,
    visible:!!row && row.height > 0 && (row.height > box.height ?
        row.top <= box.top + 2 && row.bottom >= box.bottom - 2 :
        row.top >= box.top - 2 && row.bottom <= box.bottom + 2),
    directories:get('command-history-cwd').options.length, directory:get('command-history-cwd').value,
    outputMatch:output?.value.slice(output.selectionStart,output.selectionEnd) === 'ampneedle',
    blocks:!get('command-block-panel').hidden, draftEmpty:!get('input').value,
};
"""


def exercise(driver, owned, args):
    args.output.mkdir(parents=True, exist_ok=True)
    evidence = {"binary_sha256": args.sha256, "backend": args.backend, "samples": {}}
    history = owned / "state" / "aether" / "history.jsonl"
    history.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with history.open("x", encoding="utf-8") as file:
        history.chmod(0o600)
        for index in range(2000):
            file.write(json.dumps(record(index), ensure_ascii=False) + "\n")
    evidence["history_bytes"] = history.stat().st_size
    fixture = owned / "long-output.py"
    fixture.write_text('for i in range(1250):\n    print(f"{i:04} ampneedle 中文 " + "x"*120)\n')

    def sequence():
        files = list((owned / "data").rglob("completed-command-panes/*.json"))
        return json.loads(files[0].read_text())["history"]["next_sequence"] if len(files) == 1 else 0

    def ready():
        wait(lambda: driver.execute("""
            return !document.querySelector('#input').disabled && !document.querySelector('#workflows').disabled;
        """), "writable local jsh prompt")

    def send(command):
        before = sequence()
        driver.type("#input", command)
        driver.type("#send", "\ue007")
        wait(lambda: sequence() > before, "committed command")
        ready()

    def wayland(*keys):
        runtime = owned / "runtime"
        display = next(p.name for p in runtime.glob("wayland-*") if p.is_socket())
        subprocess.run(["wtype", "-s", "150", *keys, "-s", "50"], check=True, timeout=5,
                       env=dict(os.environ, XDG_RUNTIME_DIR=str(runtime), WAYLAND_DISPLAY=display))

    def shortcut(key):
        driver.execute("document.querySelector('#ime-input').focus()")
        if args.backend == "wayland":
            wayland("-M", "ctrl", "-M", "shift", "-k", key, "-m", "shift", "-m", "ctrl")
        else:
            driver.keys("\ue009", "\ue008", key)
            driver.command("DELETE", "/actions")

    def control(selector, key):
        # Modified Home/End sent by WebKitWebDriver on Wayland can leave
        # focus unmoved in the query. Use the private keyboard directly.
        if args.backend == "wayland":
            wayland("-M", "ctrl", "-k", key, "-m", "ctrl")
        else:
            code = {"End": "\ue010", "Home": "\ue011", "f": "f"}[key]
            driver.type(selector, "\ue009" + code + "\ue000")

    def state():
        return driver.execute(STATE)

    def check(label, assertion):
        def read():
            row = state()
            return row if assertion(row) else None
        return wait(read, label)

    def measure(name, action, assertion):
        driver.execute("window.startSample()")
        action()
        check(name, assertion)
        # Allow WebKit's first paint after the last result mutation.
        time.sleep(.10)
        sample = driver.execute("""
            const sample = window.sample;
            window.sample = null;
            delete sample.start;
            delete sample.lastFrame;
            return sample;
        """)
        evidence["samples"][name] = sample
        assert sample["keys"] and "lastChangeMs" in sample, sample
        row = state()
        assert assertion(row), row
        return row

    def write(name):
        (args.output / name).write_text(json.dumps(evidence, indent=2) + "\n")

    def preview(index):
        wait(lambda: driver.execute("""
            return document.activeElement.id === 'command-history-detail' &&
                document.querySelector('#command-history-text').textContent === arguments[0] &&
                document.querySelector('#command-history-location').textContent === arguments[1];
        """, [record(index)["command"], record(index)["cwd"]]), f"F4 displays record {index} and its path")
        driver.type("#command-history-detail", "\ue00c")

    recall = "#command-history-query"
    search = "#command-block-query"
    focused = '#command-history-results button[aria-current="true"]'
    try:
        driver.type("#open-integrated", "\ue007")
        ready()
        send("true")
        for index in range(4):
            send(f"/usr/bin/python3 -I {shlex.quote(str(fixture))} {index}")
        before = sequence()
        driver.execute(INSTRUMENT)
        rows = measure("open_history", lambda: shortcut("h"), lambda r:
                       r["history"] and r["count"] == 100 and r["status"].startswith("2000 matching commands."))
        assert rows["directories"] >= 1995 and rows["focused"] == recall[1:]
        control(recall, "End")
        check("Ctrl+End reveals last result", lambda r:
              r["index"] == 100 and r["focused"] == "command-history-command-100" and r["visible"])
        control(focused, "Home")
        check("Ctrl+Home reveals first result", lambda r: r["index"] == 1 and r["visible"])
        control(focused, "End")
        check("last result remains reachable", lambda r: r["index"] == 100 and r["visible"])
        control(focused, "f")
        measure("filter_history", lambda: driver.type(recall, "ampneedle"), lambda r:
                r["query"] == "ampneedle" and r["status"].startswith("1995 matching commands.")
                and r["visible"] and r["count"] == 100)
        measure("narrow_history", lambda: driver.type(recall, " 0042"), lambda r:
                r["query"] == "ampneedle 0042" and r["count"] == 1 and r["visible"])
        driver.type(recall, "\ue034")
        preview(42)
        check("return from preview", lambda r: r["focused"].startswith("command-history-command-") and r["visible"])
        driver.type("#command-history-reset", "\ue007")
        check("restore all commands", lambda r: not r["query"] and r["count"] == 100)
        # Five real completions put synthetic command 1905 at the end of
        # the first page. Keep it visible when neighboring rows return.
        control(recall, "End")
        check("last record after reset", lambda r: r["index"] == 100 and r["visible"])
        control(focused, "f")
        driver.type(recall, "1905")
        check("selected record becomes the only match", lambda r: r["count"] == 1 and r["visible"])
        driver.type(recall, "\ue003")
        check("selected record after expanding the list", lambda r: r["count"] > 1 and r["visible"])
        time.sleep(.10)
        assert state()["visible"], "selection moved after wrapping neighboring rows"
        driver.type("#command-history-reset", "\ue007")
        driver.type("#command-history-cwd", "\ue010")
        check("last directory filters one command", lambda r:
              r["directory"] == record(5)["cwd"] and r["count"] == 1 and r["visible"])
        driver.type("#command-history-close", "\ue007")
        check("closed history", lambda r: not r["history"])
        # A cold read sometimes completes between two keys. Hold a real
        # reply until all four navigation keys have reached the empty list.
        driver.execute("window.startSample(); Object.assign(window.sample, {navigation:[], inserts:0});")
        shortcut("h")
        wait(lambda: driver.execute("return !!window.releaseHistory"), "native history reply")
        driver.type(recall, "ampneedle\ue015\ue015\ue015\ue034")
        check("keys typed before history arrived", lambda r:
              r["history"] and r["count"] == 0 and r["query"] == "ampneedle" and r["focused"] == recall[1:])
        driver.execute("window.releaseHistory(); delete window.releaseHistory;")
        preview(1997)
        check("return to third match", lambda r:
              r["index"] == 3 and r["visible"] and r["focused"].startswith("command-history-command-"))
        pending = driver.execute("""
            const {reads, navigation, inserts} = window.sample;
            window.sample = null;
            return {reads, navigation, inserts};
        """)
        evidence["pending_history"] = pending
        assert pending == {"reads": 1, "navigation": ["ArrowDown"] * 3 + ["F4"], "inserts": 0}, pending
        assert sequence() == before and state()["draftEmpty"]
        driver.type("#command-history-close", "\ue007")
        check("close after pending preview", lambda r: not r["history"])
        measure("open_blocks", lambda: shortcut("g"), lambda r:
                r["blocks"] and r["count"] == 5 and r["focused"] == search[1:])
        measure("filter_blocks", lambda: driver.type(search, "ampneedle"), lambda r:
                r["query"] == "ampneedle" and r["count"] == 500)

        def at(index, *, selection=True):
            def reached(row):
                return (row["focused"] == search[1:] and row["index"] == index and row["visible"]
                        and (not selection or row["outputMatch"]) and row["status"].startswith(
                            f"Match {index} of 500. Line {index} · Column 6."))
            return reached

        def page_round_trip(view):
            # The final rows all have equally wide three-digit labels.
            rows = driver.execute("""
                const list = document.getElementById('command-block-matches');
                const last = list.lastElementChild;
                const pitch = last.offsetTop - last.previousElementSibling.offsetTop;
                return Math.max(1, Math.floor(list.clientHeight/pitch));
            """)
            assert 0 < rows < 500
            evidence[view + "_page_rows"] = rows
            measure(view + "_page_up", lambda: driver.type(search, "\ue00e"), at(500 - rows))
            measure(view + "_page_down", lambda: driver.type(search, "\ue00f"), at(500))
            for step in ("_page_up", "_page_down"):
                assert evidence["samples"][view + step]["scans"] == 0

        measure("jump_forward", lambda: driver.type(search, "\ue015" * 24), at(24))
        measure("jump_and_wrap", lambda: driver.type(search, "\ue013" * 24), at(500))
        page_round_trip("shell")
        # Send the keys in the same WebDriver request as the query. A scan
        # may be queued or running when navigation reaches the input field.
        for label, key, index in (("down", "\ue015", 3), ("up", "\ue013", 498), ("f3", "\ue033", 3)):
            driver.type("#command-block-query-clear", "\ue007")
            check("reset completed commands", lambda r: not r["query"] and r["count"] == 5)
            measure("typed_" + label, lambda: driver.type(search, "ampneedle" + key * 3), at(index))
        assert sequence() == before and state()["draftEmpty"]
        driver.type(search, "\ue00c")
        # A compact Block list can lose its scroll offset when WebKit
        # replaces the results. Reopening must only reveal the retained row.
        driver.type("#terminal-block-mode", "\ue007")
        shortcut("g")
        check("Block search", lambda r: r["focused"] == search[1:] and r["count"] == 500)
        driver.type("#command-block-query-clear", "\ue007")
        check("Block search reset", lambda r: not r["query"] and r["count"] == 5)
        driver.type(search, "ampneedle\ue013")
        check("last Block search result", at(500))
        page_round_trip("block")
        driver.execute("""
            const field = document.querySelector('#command-block-list textarea[data-search-hit]');
            field.setSelectionRange(0, 4);
            window.manualBlockSelection = field;
        """)
        measure("refresh_blocks", lambda: driver.type(search, "\ue035"), at(500, selection=False))
        assert driver.execute("""
            const field = window.manualBlockSelection;
            delete window.manualBlockSelection;
            return field.isConnected && field.selectionStart === 0 && field.selectionEnd === 4;
        """), "revealing a row overwrote the user's output selection"
        driver.type(search, "\ue013")
        check("penultimate result", at(499))
        driver.type(search, "\ue00c")
        measure("reopen_blocks", lambda: shortcut("g"), at(499, selection=False))
        driver.type(search, "\ue013")
        check("before changing panes", at(498))
        assert sequence() == before and state()["draftEmpty"]

        def current_tab():
            return driver.execute("return document.querySelector('#local-tab-list [aria-current=true]')?.dataset.epoch")

        first = current_tab()
        driver.type("#new-jsh-tab", "\ue007")
        wait(lambda: (tab := current_tab()) and tab != first, "another local pane")
        ready()
        driver.type("#local-tab-list [data-epoch=" + json.dumps(first) + "]", "\ue007")
        wait(lambda: current_tab() == first, "original local pane")
        ready()
        measure("return_to_blocks", lambda: shortcut("g"), at(498, selection=False))
        driver.type(search, "\ue00c")
        driver.close_terminal()
        driver.close_terminal()
    except Exception:
        try:
            evidence["state"] = state()
        except Exception as diagnostic:
            evidence["diagnostic_error"] = type(diagnostic).__name__
        write("failure.json")
        raise
    evidence["result"] = "passed"
    write("result.json")
    print(json.dumps(evidence))


if __name__ == "__main__":
    BLOCK["run_test"](exercise, __doc__)
