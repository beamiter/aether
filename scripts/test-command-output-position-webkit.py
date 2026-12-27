#!/usr/bin/env python3
"""Verify long command output while changing jsh panes and splitting the window."""
import json
from pathlib import Path
import runpy
import shlex
import time

BLOCK = runpy.run_path(str(Path(__file__).with_name("test-command-block-search-webkit.py")))
wait = BLOCK["wait"]

# The 651 short rows fit both widths. The next 599 have identical lengths
# and wrap the same way. Their measured row count lets the test recover the
# source line independently of the application's layout code.
OUTPUT = """
import sys
name = sys.argv[1]
for i in range(1250):
    head = f'\\x1b[34m{name}\\x1b[0m' if i < 80 and name == 'B' else name
    print(head + f' {i:04} 你' + 'x' * (172 if i >= 651 else 0))
"""

APPEND = """
from pathlib import Path
import time
root = Path(__file__).parent
(root / 'began').touch()
for i in range(600):
    if (root / 'release').is_file():
        break
    time.sleep(.05)
else:
    raise SystemExit(1)
for i in range(50):
    print('later', i)
(root / 'finished').touch()
"""

STATE = """
const get = id => document.getElementById(id);
const list = get('command-block-list'), tab = get('local-tab-list').querySelector('[aria-current=true]');
const area = list.querySelector('details [data-copy-region=output]');
const reading = {
    tab:tab?.dataset.epoch, count:list.childElementCount, split:get('terminal-panes').dataset.split,
    ready:!get('workflows').disabled, draftEmpty:!get('input').value,
    live:get('block-live').textContent, tail:list.scrollHeight-list.clientHeight-list.scrollTop < 3,
    keys:window.outputPageKeys, mode:get('active-pane').dataset.presentation,
};
if (!area?.clientHeight) return reading;
const css = getComputedStyle(area), pitch = parseFloat(css.lineHeight);
const padding = parseFloat(css.paddingTop);
const rows = Math.round((area.scrollHeight-padding-parseFloat(css.paddingBottom))/pitch);
const wraps = (rows - Number(area.tagName === 'TEXTAREA') - 651)/599;
const row = Math.max(0, Math.floor((area.scrollTop-padding)/pitch));
const bounds = area.getBoundingClientRect(), outer = list.getBoundingClientRect();
return {...reading, wraps, width:area.clientWidth, tag:area.tagName,
    first:(area.value ?? area.textContent).slice(0,1),
    position:area.scrollTop, end:area.scrollHeight-area.clientHeight,
    source:row < 651 ? row : 651 + Math.floor((row-651)/wraps),
    visible:bounds.bottom > outer.top && bounds.top < outer.bottom,
    focused:document.activeElement === area};
"""


def exercise(driver, owned, args):
    args.output.mkdir(parents=True, exist_ok=True)
    evidence = {"binary_sha256": args.sha256, "backend": args.backend, "readings": {}}
    output = owned / "rows.py"
    output.write_text(OUTPUT)
    gate = owned / "append.py"
    gate.write_text(APPEND)
    release = owned / "release"
    driver.execute("""
        window.outputPageKeys = 0;
        document.addEventListener('keydown', event => {
            if (event.isTrusted && event.key === 'PageDown' && event.target.dataset.copyRegion === 'output')
                window.outputPageKeys++;
        }, true);
    """)

    def state():
        return driver.execute(STATE)

    def check(label, assertion):
        # A trusted Page Down can animate in a styled pre. Compare the
        # settled viewport, including its exact pixel offset, after returning.
        prior = None
        since = time.monotonic()

        def stable():
            nonlocal prior, since
            row = state()
            if row != prior:
                prior, since = row, time.monotonic()
            if assertion(row) and time.monotonic() - since >= .15:
                return row
            return None

        row = wait(stable, label)
        evidence["readings"][label] = row
        return row

    def create(name, opener, mode, tag, page, peer=None):
        driver.type(opener, "\ue007")
        wait(lambda: state()["ready"], "new jsh prompt")
        driver.type("#input", f"/usr/bin/python3 -I {shlex.quote(str(output))} {name}")
        driver.type("#send", "\ue007")
        wait(lambda: state()["ready"] and state()["draftEmpty"], "committed command")
        driver.type(mode, "\ue007")
        start = check("initial_" + name, lambda r: r.get("first") == name and r["tag"] == tag
                      and r["position"] > 0 and abs(r["position"] - r["end"]) < 2)
        if peer:
            # Keep both the list and the nested output at their live end,
            # then check the reader in the other pane after a round trip.
            def live(row):
                return (row.get("first") == name and row["tab"] == start["tab"] and row["tail"]
                        and row["visible"] and abs(row["position"] - row["end"]) < 2)

            driver.type("#split-local", "\ue007")
            check("live_split", lambda r: live(r) and r["width"] < start["width"])
            activate("live_peer", peer, True)
            driver.type("#local-tab-list [data-epoch=" + json.dumps(start["tab"]) + "]", "\ue007")
            check("live_return", lambda r: live(r) and r["width"] < start["width"])
            driver.type("#split-local", "\ue007")
            check("live_single", lambda r: live(r) and r["width"] == start["width"])
        # Set the starting page, then use a trusted key to move the viewport.
        driver.execute("""
            const area = document.querySelector('#command-block-list details [data-copy-region=output]');
            area.scrollIntoView({block:'center'});
            area.focus({preventScroll:true});
            area.scrollTop = arguments[0]*parseFloat(getComputedStyle(area).lineHeight)+5;
        """, [page])
        before = state()["position"]
        driver.keys("\ue00f")
        driver.command("DELETE", "/actions")
        row = check("reading_" + name, lambda r: r.get("focused") and r["keys"] == start["keys"] + 1
                    and before < r["position"] < r["end"] and r["visible"])
        assert int(row["wraps"]) == row["wraps"] > 1
        return row

    def same(row, original):
        return (row.get("first") == original["first"] and row["tab"] == original["tab"]
                and row["source"] == original["source"] and row["visible"] and row["draftEmpty"]
                and row["ready"] and not row["focused"])

    def activate(label, original, narrower=False):
        driver.type("#local-tab-list [data-epoch=" + json.dumps(original["tab"]) + "]", "\ue007")
        row = check(label, lambda r: same(r, original))
        if narrower:
            assert row["width"] < original["width"] and row["wraps"] > original["wraps"]
        else:
            assert abs(row["position"] - original["position"]) <= 1

    try:
        first = create("A", "#open-integrated", "#terminal-block-mode", "TEXTAREA", 1582)
        second = create("B", "#new-jsh-tab", "#terminal-chat-toggle", "PRE", 999, peer=first)
        assert first["tab"] != second["tab"]
        activate("return_A", first)
        activate("return_B", second)
        driver.type("#split-local", "\ue007")
        check("split_B", lambda r: r["split"] == "right" and same(r, second) and r["wraps"] > second["wraps"])
        activate("split_A", first, True)
        driver.type("#ime-input", f"/usr/bin/python3 -I {shlex.quote(str(gate))}\ue007")
        wait(lambda: (owned / "began").is_file(), "delayed command started")
        activate("peer_B", second, True)
        release.touch()
        wait(lambda: (owned / "finished").is_file(), "background command produced output")
        activate("append_A", first, True)
        check("unread", lambda r: r["count"] == 2 and r["live"].startswith("1 new") and same(r, first))
        driver.type("#block-live", "\ue007")
        check("live", lambda r: r["tail"] and r["live"].startswith("Live") and r["draftEmpty"])
        driver.close_terminal()
        driver.close_terminal()
    except Exception:
        try:
            evidence["state"] = state()
        except Exception as diagnostic:
            evidence["diagnostic_error"] = type(diagnostic).__name__
        (args.output / "failure.json").write_text(json.dumps(evidence, indent=2) + "\n")
        raise
    finally:
        release.touch()
    evidence["result"] = "passed"
    (args.output / "result.json").write_text(json.dumps(evidence, indent=2) + "\n")
    print(json.dumps(evidence))


if __name__ == "__main__":
    BLOCK["run_test"](exercise, __doc__)
