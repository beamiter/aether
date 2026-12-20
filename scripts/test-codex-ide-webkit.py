#!/usr/bin/python3
"""Check Codex IDE layout, selection and focus in WebKitGTK with local snapshots.

Run xvfb-run -a /usr/bin/python3 scripts/test-codex-ide-webkit.py after npm ci.
Only the IDE module is loaded. No terminal, app-server or account is used.
"""
import json
from pathlib import Path
import re
import subprocess

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2


ROOT = Path(__file__).resolve().parents[1]
EXERCISE = r"""
(() => {
  const get = name => document.getElementById('codex-ide-' + name);
  const check = (condition, name) => { if (!condition) throw Error(name); };
  const calls = [];
  const api = codex.installCodexIde(document, async name => {
    if (name !== 'codex_ide_snapshot') calls.push(name);
    return null;
  });
  get('open').click();
  const entries = Array.from({length:160}, (_, i) => ({
    id:i+1, kind:i%2 ? 'assistant' : 'user', paths:['src/file'+i+'.rs'],
    text:i%2 ? '**Review**\n\n' + 'Long reply body. '.repeat(190) : 'Question '+i
  }));
  entries.push({kind:'activity', id:161, text:'Check output',
    details:'before\n'.repeat(35)+'needle\n'+'after\n'.repeat(25), paths:[]});
  const code = 'let value = "'+'\x60'.repeat(3)+'";';
  const tail = {kind:'assistant', id:162, text:'Example\n~~~rust\n'+code+'\n~~~\n', paths:[]};
  entries.push(tail);
  const snapshot = {root:'/work/demo', thread_id:'example', revision:0, ready:true, running:true,
    status:'Working…', entries, threads:[], active_plan:'✓ setup\n▸ build\n○ finish'};
  const render = () => { snapshot.revision++; api.render({lease:1,snapshot:structuredClone(snapshot)}); };
  render();
  const items = get('entries'), panel = get('panel'), input = get('input');
  const first = items.querySelector('pre'), card = items.querySelector('.codex-ide-code-card');
  input.value = 'Draft';
  const selection = document.getSelection();
  selection.selectAllChildren(first);
  tail.text += ' src/new.rs:7 ';
  render();
  check(selection.toString() === first.textContent, 'earlier selection lost on stream');
  check(items.contains(card), 'unchanged highlighted code replaced');
  selection.removeAllRanges();
  card.querySelector('.codex-ide-quote-code').click();
  const fence = '\x60'.repeat(4);
  check(input.value === 'Draft\n\n'+fence+'rust\n'+code+'\n'+fence+'\n\n', 'wrong fence or code');

  get('files-toggle').click();
  const file = get('files-list').querySelector('.codex-ide-file-name');
  file.focus();
  tail.text += ' src/more.rs ';
  render();
  check(document.activeElement === file, 'file button lost focus');
  get('files-close').click();
  get('find-toggle').click();
  const query = get('find');
  query.value = 'needle';
  query.dispatchEvent(new Event('input'));
  const tool = items.querySelector('[data-find-current] pre');
  const range = document.createRange(), start = tool.textContent.indexOf('needle');
  range.setStart(tool.firstChild, start);
  range.setEnd(tool.firstChild, start+6);
  const visible = () => {
    const hit = range.getBoundingClientRect(), box = items.getBoundingClientRect();
    return hit.height > 0 && hit.top >= box.top && hit.bottom <= box.bottom;
  };
  check(visible(), 'search result hidden');
  snapshot.approval = {token:1, kind:'command', text:'x'.repeat(5400)+' END'};
  snapshot.approvals_pending = 2;
  render();
  check(visible(), 'new approval obscured search result');
  check(panel.scrollWidth <= panel.clientWidth+1 && panel.scrollHeight <= panel.clientHeight+1,
        'outer panel clipped');
  items.scrollTop += 280;
  const top = items.scrollTop;
  tail.text += 'growing';
  render();
  check(items.scrollTop === top, 'stream overrode manual scroll');
  get('review-open').click();
  const review = get('review'), text = get('review-text');
  check(review.open && text.textContent.endsWith(' END') && text.clientHeight > 200,
        'expanded request clipped');
  text.scrollTop = text.scrollHeight;
  check(text.scrollTop > 0, 'request not scrollable');
  snapshot.approval = {token:2, kind:'command', text:'second'};
  render();
  check(!review.open && !text.textContent && !get('approval-text').scrollTop, 'stale approval');
  check(!calls.length && !input.disabled && get('send').disabled, 'unexpected action or editor state');
  return JSON.stringify([innerWidth, innerHeight, entries.length]);
})()
"""


def exercise(html, bundle, width, height):
    window = Gtk.Window()
    window.set_default_size(width, height)
    web = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    window.add(web)
    window.show_all()
    result = []

    def finish(view, response):
        try:
            value = view.evaluate_javascript_finish(response)
            result.append(json.loads(value.to_string()))
        except GLib.Error as error:
            result.append(str(error))
        finally:
            Gtk.main_quit()

    def loaded(view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            view.evaluate_javascript(bundle + "\n;" + EXERCISE, -1, None, None, None, finish)

    web.connect("load-changed", loaded)
    web.load_html(html, (ROOT / "web/index.html").as_uri())
    timer = GLib.timeout_add_seconds(20, Gtk.main_quit)
    Gtk.main()
    window.destroy()
    if result:
        GLib.source_remove(timer)
    if result != [[width, height, 162]]:
        raise RuntimeError(f"{width}×{height} failed, {result or 'timeout'}")
    print(f"PASS {width}×{height}")


if __name__ == "__main__":
    source = (ROOT / "web/index.html").read_text()
    html = re.sub(r"<script\b[^>]*></script>", "", source)
    bundle = subprocess.check_output(
        ["node_modules/.bin/esbuild", "web/codex-ide.js", "--bundle", "--global-name=codex"],
        cwd=ROOT, text=True,
    )
    for dimensions in [(1080, 720), (730, 508), (360, 750)]:
        exercise(html, bundle, *dimensions)
