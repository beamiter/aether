#!/usr/bin/env python3
"""Check pending keyboard navigation across real local jsh panes."""
import json
import os
from pathlib import Path
import runpy
import subprocess

BLOCK = runpy.run_path(str(Path(__file__).with_name("test-command-block-search-webkit.py")))
wait = BLOCK["wait"]

STATE = """
const get = id => document.getElementById('workspace-block-' + id);
const list = get('results'), selected = list.querySelector('[aria-selected=true]');
const field = document.activeElement;
return {
    open:get('search').open, busy:list.getAttribute('aria-busy') === 'true',
    rows:list.childElementCount, index:Array.from(list.children).indexOf(selected) + 1,
    group:get('pane-position').textContent, focused:field.id,
    linked:!!selected && field.getAttribute('aria-activedescendant') === selected.id,
    pane:document.querySelector('#local-tab-list [aria-current=true]')?.dataset.epoch,
    ready:!document.getElementById('input').disabled && !document.getElementById('workflows').disabled,
    empty:!document.getElementById('input').value,
};
"""


def exercise(driver, owned, args):
    args.output.mkdir(parents=True, exist_ok=True)
    evidence = {"binary_sha256": args.sha256, "backend": args.backend, "samples": {}}
    query = "#workspace-block-query"
    refine = "#workspace-block-filter"

    def state():
        return driver.execute(STATE)

    def sequence():
        return sum(json.loads(path.read_text())["history"]["next_sequence"]
                   for path in (owned / "data").rglob("completed-command-panes/*.json"))

    def command(pane, index):
        # Split the needle so the match must come from captured output.
        return f"printf 'cross%s-group{pane}{index} 中\\n' needle"

    def chord(key):
        if args.backend == "wayland":
            runtime = owned / "runtime"
            display = next(p.name for p in runtime.glob("wayland-*") if p.is_socket())
            keys = ["-M", "shift", "-M", "alt", "-k", "f", "-m", "alt", "-m", "shift"] \
                if key == "f" else ["-k", key]
            subprocess.run(["wtype", "-s", "150", "-M", "ctrl", *keys, "-m", "ctrl", "-s", "50"],
                           check=True, timeout=5, env=dict(os.environ, XDG_RUNTIME_DIR=str(runtime), WAYLAND_DISPLAY=display))
        else:
            keys = {"f": ["\ue008", "\ue00a", "f"], "Down": ["\ue015"], "l": ["l"]}[key]
            driver.keys("\ue009", *keys)
            driver.command("DELETE", "/actions")

    def refresh():
        driver.execute("window.probe = {hold:true, reads:0, steps:[]}")
        driver.type(query, "\ue035")
        wait(lambda: driver.execute("return !!window.probe.release"), "pending workspace refresh")

    def check(label, keys, count, position, group, field=query, *, pending=True):
        if pending:
            assert state()["busy"] and not state()["rows"]
            driver.execute("window.probe.release(); delete window.probe.release")
        wait(lambda: (s := state())["open"] and not s["busy"] and s["rows"] == count and
             s["linked"] and s["index"] == position and s["group"] == group and s["focused"] == field[1:],
             label)
        sample = driver.execute("const {reads, steps} = window.probe; window.probe = null; return {reads, steps};")
        evidence["samples"][label] = dict(sample, position=position, count=count)
        assert sample == {"reads": 1, "steps": keys}, sample
        assert state()["pane"] == second and state()["empty"] and sequence() == before

    try:
        for pane in ["a", "b"]:
            previous = state().get("pane")
            driver.type("#open-integrated" if pane == "a" else "#new-jsh-tab", "\ue007")
            wait(lambda: (s := state())["ready"] and s["pane"] and s["pane"] != previous, "new integrated tab")
            if pane == "a":
                first = state()["pane"]
            for index in range(5):
                before = sequence()
                driver.type("#input", command(pane, index))
                driver.type("#send", "\ue007")
                wait(lambda: sequence() > before and state()["ready"], "completed command")

        before, second = sequence(), state()["pane"]
        driver.execute("document.getElementById('ime-input').focus()")
        chord("f")
        wait(lambda: (s := state())["open"] and s["rows"] == 10 and not s["busy"], "cross-pane results")
        # WebDriver can pause longer than the debounce between letters.
        # Count reads for one final edit and its three navigation keys.
        driver.type(query, "crossneedle")
        wait(lambda: driver.execute("""
            const list = document.getElementById('workspace-block-results');
            return list.getAttribute('aria-busy') === 'false' && list.childElementCount === 10 &&
                list.querySelector('mark')?.textContent === 'crossneedle';
        """), "settled workspace search prefix")
        driver.execute("""
            const raw = window.fetch, list = document.getElementById('workspace-block-results');
            window.probe = {hold:false, reads:0, steps:[]};
            window.fetch = async (...args) => {
                const response = raw.apply(window, args), p = window.probe;
                if (!p || !String(args[0]).endsWith('/search_workspace_blocks')) return response;
                p.reads++;
                if (!p.hold || p.reads !== 1) return response;
                const reply = await response;
                await new Promise(resolve => {p.release = resolve;});
                return reply;
            };
            document.addEventListener('keydown', event => {
                const p = window.probe;
                if (!p || !event.isTrusted || !['ArrowDown', 'Enter'].includes(event.key)) return;
                if (p.hold && list.getAttribute('aria-busy') !== 'true') return;
                p.steps.push((event.ctrlKey ? 'Ctrl+' : '') + event.key);
            }, true);
        """)
        driver.type(query, "-\ue015\ue015\ue015")
        check("typed", ["ArrowDown"] * 3, 10, 4, "1 / 2", pending=False)
        refresh()
        chord("Down")
        check("next_pane", ["Ctrl+ArrowDown"], 10, 6, "2 / 2")
        refresh()
        driver.type(query, "\ue015\ue007")
        check("no_delayed_enter", ["ArrowDown", "Enter"], 10, 6, "2 / 2")
        refresh()
        chord("l")
        driver.type(refine, "cmd:groupa\ue015\ue015")
        check("filtered", ["ArrowDown"] * 2, 5, 3, "", refine)
        driver.type(refine, "\ue007")
        wait(lambda: driver.execute("""
            return !document.getElementById('workspace-block-search').open &&
                document.querySelector('#local-tab-list [aria-current=true]')?.dataset.epoch === arguments[0] &&
                document.querySelector('.command-block[data-current=true] code')?.textContent === arguments[1] &&
                getSelection().toString() === 'crossneedle-' && document.activeElement.tagName === 'PRE';
        """, [first, command("a", 2)]), "fresh Enter opens the exact matching output in the other pane")
        assert sequence() == before and state()["empty"]
        driver.close_terminal()
        driver.close_terminal()
        evidence["result"] = "passed"
    except Exception:
        try:
            evidence["state"] = state()
        except Exception as diagnostic:
            evidence["diagnostic_error"] = type(diagnostic).__name__
        raise
    finally:
        name = "result.json" if evidence.get("result") == "passed" else "failure.json"
        (args.output / name).write_text(json.dumps(evidence, indent=2) + "\n")
    print(json.dumps(evidence))


if __name__ == "__main__":
    BLOCK["run_test"](exercise, __doc__)
