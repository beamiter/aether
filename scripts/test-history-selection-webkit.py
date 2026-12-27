#!/usr/bin/env python3
"""Use the native archive, live PTY and OS clipboard to check anchored copy."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import runpy
import shlex
import socket
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
NATIVE = runpy.run_path(str(HERE / 'test-two-local-webkit.py'))
ROWS = [
    'aether-archive-0152 中',
    'aether-archive-0153 OK',
    'aether-archive-0154 中',
]
EXPECTED = '\n'.join(ROWS)
POISON = b'aether-unrelated-clipboard-before-copy'

PRODUCER = r'''
import fcntl, json, os, select, struct, sys, termios, time, tty
from pathlib import Path

root = Path(sys.argv[1])
device = os.ttyname(0)
pid = os.getpid()
original = termios.tcgetattr(0)
birth = Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[19]

def publish(replies):
    window = fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8))
    rows, columns, _, _ = struct.unpack('HHHH', window)
    update = root / 'producer.pending'
    update.write_text(json.dumps(dict(pid=pid, birth=birth, tty=device, rows=rows, columns=columns, replies=replies)))
    update.replace(root / 'producer.json')

def read_status():
    reply = b''
    until = time.monotonic() + 3
    while len(reply) < 4:
        readable, _, _ = select.select([0], [], [], max(0, until - time.monotonic()))
        if not readable:
            raise TimeoutError('terminal status query')
        reply += os.read(0, 4 - len(reply))
    if reply != b'\x1b[0n':
        raise ValueError(f'wrong DSR: {reply!r}')

try:
    tty.setraw(0)
    os.write(1, b'\x1b[3J\x1b[2J\x1b[H')
    if (root / 'large-archive').is_file():
        for start in range(0, 65536, 256):
            batch = []
            for number in range(start, start + 256):
                tag = f'aether-archive-{number // 4096:04}' if number % 4096 == 0 else f'stream-row-{number:05}'
                batch.append(('\x1b[32m' + tag + ' 中文 sample record\x1b[0m\r\n').encode())
            data = b''.join(batch)
            while data:
                data = data[os.write(1, data):]
        # Wait until the PTY has processed the complete burst.
        os.write(1, b'\x1b[5n')
        read_status()
        if (root / 'sparse-keys').is_file():
            publish(1)
            raise SystemExit(0)
    else:
        for number in range(278):
            line = f'aether-archive-{number:04}'
            if number in (152, 154):
                line += ' 中'
            else:
                line += ' OK' if number == 153 else ' artifact cache contents ready'
            if number % 23 == 0:
                line += ' ' + 'wrap-geometry-' * 9
            # Copy and reflow cross both styled ASCII and wide Unicode archive rows.
            os.write(1, ('\x1b[32m' + line + '\x1b[0m\r\n').encode())
    publish(0)
    bound = time.monotonic() + 85
    while not (root / 'start-live').exists():
        if time.monotonic() > bound:
            raise TimeoutError('start-live')
        time.sleep(.03)
    replies = 0
    while not (root / 'finish-live').exists():
        if time.monotonic() > bound:
            raise TimeoutError('finish-live')
        os.write(1, f'\x1b[?2026hAETHER_LIVE_UPDATE_{replies:04}\r\n\x1b[5n\x1b[?2026l'.encode())
        read_status()
        replies += 1
        publish(replies)
        time.sleep(.06)
    os.write(1, b'\r\nAETHER_LIVE_TAIL_AFTER_HISTORY\r\n')
    (root / 'tail-written').touch()
except Exception as error:
    (root / 'producer-error').write_text(repr(error))
    raise
finally:
    termios.tcsetattr(0, termios.TCSANOW, original)
'''

READ = """
const output=document.querySelector('#history-output'), canvas=document.querySelector('#history-canvas');
return {text:output.value,selected:output.value.slice(output.selectionStart,output.selectionEnd),
  label:document.querySelector('#history-label').textContent,
  current:document.querySelector('#cursor-status').textContent,
  view:!document.querySelector('#history-viewport').hidden,
  width:parseFloat(canvas.style.width), first:Number(canvas.dataset.firstRow)};
"""


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def narrow_find(driver, wait):
    """Keep the query reachable if a docked inspector becomes an overlay."""
    def visible():
        return driver.execute("""
            const input=document.querySelector('#history-find-query'), box=input.getBoundingClientRect();
            return document.activeElement===input&&box.width>0&&
                document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)===input&&
                document.querySelector('#history-actions').getBoundingClientRect().top>box.bottom;
        """)

    def inspector():
        return driver.execute("""
            const inspector=document.querySelector('#session-tools');
            return inspector.open?(inspector.classList.contains('session-overlay')?'overlay':'docked'):'closed';
        """)

    def find():
        driver.execute("document.querySelector('#ime-input').focus({preventScroll:true});")
        driver.keys('\ue009', '\ue008', 'f')
        wait(visible, 'Ctrl+Shift+F did not expose a focused query field')

    def close():
        # WebDriver Clear may release focus. Deliver Escape to the panel.
        driver.type('#history-find-query', '\ue00c')
        wait(lambda: driver.execute("return !document.querySelector('#terminal-history').open;"),
             'Escape did not leave the in-place history panel')

    wait(lambda: inspector() == 'docked', 'expected a wide docked inspector')
    find()
    assert inspector() == 'docked'
    driver.command('POST', '/window/rect', {'width': 660, 'height': 550})
    wait(lambda: inspector() == 'closed' and visible(), 'inspector covered the focused search after resizing')
    close()
    driver.type('#show-session-tools', '\ue007')
    wait(lambda: inspector() == 'overlay', 'narrow inspector did not overlap the terminal')
    find()
    assert inspector() == 'closed'
    driver.type('#history-find-query', 'aether-archive-0153')
    driver.keys('\ue007')
    wait(lambda: driver.execute("""
        const viewport=document.querySelector('#history-viewport'), box=viewport.getBoundingClientRect();
        const panel=document.querySelector('#terminal-history').getBoundingClientRect();
        const text=document.querySelector('#history-output');
        return text.value.slice(text.selectionStart,text.selectionEnd)==='aether-archive-0153'&&
            !viewport.hidden&&box.height>0&&box.top>=panel.top&&box.bottom<=panel.bottom;
    """), 'the selected archive grid was clipped by a short pane')
    driver.clear('#history-find-query')
    close()
    driver.command('POST', '/window/rect', {'width': 1380, 'height': 1000})
    driver.type('#show-session-tools', '\ue007')
    wait(lambda: inspector() == 'docked', 'wide inspector did not re-open')


def observe_matches(driver):
    """Measure the JS representation of Tauri replies, without recording the archive."""
    driver.execute("""
        const callbacks=window.__TAURI_INTERNALS__.callbacks, register=callbacks.set;
        const samples=window.historySearchSamples=[];
        callbacks.set=function(id,handler) {
            return register.call(this,id,reply=>{
                if(reply?.kind==='match'||reply?.kind==='page_match')samples.push({
                    kind:reply.kind,page:reply.page_id,position:reply.position,
                    complete:reply.complete,found:reply.found,
                    bytes:new TextEncoder().encode(JSON.stringify(reply)).length,
                    full:!!reply.projection&&!!reply.snapshot
                });
                return handler(reply);
            });
        };
    """)


def press_f3(driver, env, newer, count=1):
    if env['GDK_BACKEND'] == 'wayland':
        # Deliver the physical modifier through the private Wayland seat.
        keys = ['-k', 'F3'] * count
        if newer:
            keys = ['-M', 'shift', *keys, '-m', 'shift']
        subprocess.run(['wtype', *keys], env=env, check=True, timeout=5)
    else:
        keys = [{'type': phase, 'value': '\ue033'} for phase in ('keyDown', 'keyUp')] * count
        if newer:
            keys = [{'type': 'keyDown', 'value': '\ue008'}, *keys, {'type': 'keyUp', 'value': '\ue008'}]
        driver.command('POST', '/actions', {'actions': [{'type': 'key', 'id': 'shell-shortcuts', 'actions': keys}]})


def search_sparse_keys(driver, wait, env):
    """Deliver consecutive physical taps without a WebDriver round trip per hit."""
    observe_matches(driver)
    driver.execute("""
        window.historyKeys = [];
        window.recordHistoryKey = event => {
            if (event.isTrusted && event.key === 'F3' && !event.repeat)
                window.historyKeys.push(event.shiftKey);
        };
        document.addEventListener('keydown', window.recordHistoryKey, true);
    """)

    def selected(position):
        return driver.execute("""
            const output = document.querySelector('#history-output');
            const hit = window.historySearchSamples.at(-1);
            return hit?.position === arguments[0] && !document.querySelector('#history-find').disabled &&
                output.value.slice(output.selectionStart,output.selectionEnd) === 'aether-archive-' &&
                output.value.slice(output.selectionEnd,output.selectionEnd + 4) === arguments[1];
        """, [position, f'{16-position:04}'])

    try:
        driver.type('#history-find-query', 'aether-archive-')
        driver.click('#history-find')
        wait(lambda: selected(1), 'first sparse match')
        for newer, position in [(False, 9), (True, 1)]:
            press_f3(driver, env, newer, count=8)
            wait(lambda: selected(position), f'sparse navigation did not reach match {position}')
        taps, positions = driver.execute('return [window.historyKeys, window.historySearchSamples.map(hit=>hit.position)];')
        assert taps == [False]*8 + [True]*8, taps
        assert positions == [*range(1, 10), *range(8, 0, -1)], positions
        return {'trusted_steps': len(taps), 'match_positions': positions, 'output_rows': 65536, 'rows_between_hits': 4096}
    finally:
        driver.execute("""
            document.removeEventListener('keydown', window.recordHistoryKey, true);
            delete window.recordHistoryKey;
            delete window.historyKeys;
            delete window.__TAURI_INTERNALS__.callbacks.set;
            delete window.historySearchSamples;
        """)


def search_same_page(driver, wait, env):
    observe_matches(driver)

    def selected(position):
        return driver.execute("""
            const output=document.querySelector('#history-output');
            const last=window.historySearchSamples.at(-1);
            if(last?.position!==arguments[0]||document.querySelector('#history-find').disabled||
               output.value.slice(output.selectionStart,output.selectionEnd)!=='aether-archive-')return null;
            return output.value.slice(output.selectionEnd,output.selectionEnd+4);
        """, [position])

    def option(query, shortcut, name, checked):
        driver.clear('#history-find-query')
        driver.type('#history-find-query', query)
        if env['GDK_BACKEND'] == 'wayland':
            subprocess.run(['wtype', '-M', 'ctrl', '-k', shortcut, '-m', 'ctrl'], env=env, check=True, timeout=5)
        else:
            driver.keys('\ue009', shortcut)
        wait(lambda: driver.execute("""
            return document.querySelector('#history-find-'+arguments[0]).checked===arguments[1]&&
                   document.querySelector('#history-find-query').value===arguments[2];
        """, [name, checked, query]), f'Ctrl+{shortcut} did not toggle {name}')
        driver.click('#history-find')

    try:
        driver.type('#history-find-query', 'aether-archive-')
        driver.click('#history-find')
        positions = [1, *range(2, 14), *range(12, 0, -1)]
        numbers = []
        for i, position in enumerate(positions):
            if i:
                # F3 and Shift+F3 keep navigating from the selected match.
                press_f3(driver, env, position < positions[i-1])

            number = wait(lambda: selected(position), f'archive match {position} was not selected')
            assert number.isdecimal()
            numbers.append(int(number))
        assert numbers == [numbers[0] + 1 - position for position in positions], numbers
        samples = driver.execute('return window.historySearchSamples;')
        assert [row['position'] for row in samples] == positions
        first, rest = samples[0], samples[1:]
        assert first['kind'] == 'match' and first['full'] and first.get('page')
        assert all(row['kind'] == 'page_match' and not row['full'] and row['page'] == first['page']
                   for row in rest), samples
        assert max(row['bytes'] for row in rest) < first['bytes'] // 10
        # A jump may need several native steps. It must leave the previous
        # selection visible until the final match and keep the exact total.
        total = numbers[0] + 1
        for key, code, target in [('End', '\ue010', total), ('Home', '\ue011', 1)]:
            if env['GDK_BACKEND'] == 'wayland':
                subprocess.run(['wtype', '-M', 'ctrl', '-k', key, '-m', 'ctrl'], env=env, check=True, timeout=5)
            else:
                driver.keys('\ue009', code)
            number = wait(lambda: selected(target), f'Ctrl+{key} did not select match {target}')
            assert int(number) == total - target
            assert driver.execute("""
                const last=window.historySearchSamples.at(-1);
                return last.complete&&last.found===arguments[0]&&
                    document.querySelector('#history-find-newest').disabled===(last.position===1)&&
                    document.querySelector('#history-find-oldest').disabled===(last.position===last.found);
            """, [total])
        jumps = driver.execute('return window.historySearchSamples.slice(arguments[0]).map(s=>s.position);',
                               [len(positions)])
        assert jumps == [total, 1], jumps
        option('cach', 'w', 'whole-word', True)
        wait(lambda: driver.execute("return document.querySelector('#history-find-status').textContent.includes('No matches');"),
             'whole-word search matched part of cache')
        option('CACHE', 'i', 'case', False)
        wait(lambda: driver.execute(READ)['selected'] == 'cache', 'case folding changed selected source text')
        option('CACH(?:E|ING)', 'r', 'regex', True)
        wait(lambda: driver.execute("""
            return !document.querySelector('#history-find').disabled&&
                document.querySelector('#history-find-status').textContent.includes('Match 1 of');
        """), 'whole-word regex was not selected')
        narrow = driver.execute(READ)
        assert narrow['selected'] == 'cache' and len(narrow['text'].splitlines()) == 1
        if env['GDK_BACKEND'] == 'wayland':
            subprocess.run(['wtype', '-M', 'alt', '-k', 'Return', '-m', 'alt'], env=env, check=True, timeout=5)
        else:
            driver.keys('\ue00a', '\ue007')
        expanded = wait(lambda: (view := driver.execute(READ)) and view['selected'] == 'cache' and
                        len(view['text'].splitlines()) > 1 and view, 'Alt+Enter did not show surrounding rows')
        assert narrow['text'] in expanded['text']
        assert driver.execute("""
            const text=document.querySelector('#history-output');
            return text.value.indexOf(arguments[0])+arguments[0].indexOf('cache')===text.selectionStart;
        """, [narrow['text']]), 'a duplicate cache result displaced the selected row'
        driver.keys('\ue033')
        wait(lambda: driver.execute("""
            return document.querySelector('#history-find-status').textContent.includes('Match 2 of');
        """), 'F3 did not continue from the expanded result')
        next_match = driver.execute(READ)
        assert next_match['selected'] == 'cache' and next_match['text'] != narrow['text']
        driver.click('#copy-visible')
        return {'steps': len(rest), 'first_reply_bytes': first['bytes'],
                'repeat_reply_bytes': [row['bytes'] for row in rest],
                'ordered_selections': numbers, 'jump_positions': jumps, 'whole_word_shortcuts': True,
                'regex_context_rows': len(expanded['text'].splitlines())}
    except Exception:
        with contextlib.suppress(RuntimeError, OSError):
            print(driver.execute("""
                return {samples:window.historySearchSamples, focused:document.activeElement?.id,
                    status:document.querySelector('#history-find-status').textContent};
            """), flush=True)
        raise
    finally:
        driver.execute('delete window.__TAURI_INTERNALS__.callbacks.set; delete window.historySearchSamples;')


def page_keys(driver, wait, owned, producer):
    """Cross archive windows by source while the live PTY handles status queries."""
    driver.execute("""
        const callbacks = window.__TAURI_INTERNALS__.callbacks, register = callbacks.set;
        const test = window.archiveKeys = {reads:0, keys:[]};
        callbacks.set = function(id, handler) {
            return register.call(this, id, reply => {
                const page = typeof reply === 'string' && reply.startsWith('{') ? JSON.parse(reply) : null;
                if (!page?.rows || !page.text?.includes('stream-row-')) return handler(reply);
                test.reads++;
                const deliver = () => {
                    test.rows = page.rows.map(row => Number(row.source.row));
                    test.total = page.total_rows;
                    return handler(reply);
                };
                if (!test.hold) return deliver();
                test.hold = false;
                test.release = deliver;
            });
        };
        document.addEventListener('keydown', event => {
            if (event.isTrusted && event.target.id === 'history-viewport' && !event.repeat &&
                (event.key === 'PageUp' || event.key === 'PageDown')) test.keys.push(event.key);
        }, true);
    """)

    def state():
        return driver.execute("""
            const test = window.archiveKeys, get = id => document.getElementById(id);
            const grid = get('history-viewport'), canvas = get('history-canvas');
            const height = parseFloat(document.documentElement.style.getPropertyValue('--terminal-cell-height')) || 24;
            const index = Math.floor(grid.scrollTop/height), first = Number(canvas.dataset.firstRow);
            return {
                source:test.rows?.[index], last:test.rows?.at(-1), total:test.total,
                stride:Math.floor(grid.clientHeight/height)-1, reads:test.reads, keys:test.keys,
                top:grid.scrollTop, end:grid.scrollHeight-grid.clientHeight, left:grid.scrollLeft,
                outer:get('terminal-history').scrollTop, focused:document.activeElement === grid,
                painted:first <= index && index < first + parseFloat(canvas.style.height)/height
            };
        """)

    def press(*keys):
        codes = {'up': '\ue00e', 'down': '\ue00f'}
        actions = [{'type': phase, 'value': codes[key]} for key in keys for phase in ('keyDown', 'keyUp')]
        driver.command('POST', '/actions', {'actions': [{'type': 'key', 'id': 'archive', 'actions': actions}]})

    driver.click('#show-history')
    wait(lambda: (s := state()).get('source') and s['focused'], 'opening History did not focus the archive grid')
    driver.execute("""
        const grid = document.getElementById('history-viewport');
        grid.scrollIntoView({block:'center'});
        grid.scrollTop = 0;
        grid.scrollLeft = 36;
        window.archiveKeys.hold = true;
    """)
    start = wait(lambda: (s := state())['focused'] and s['painted'] and not s['top'] and s, 'focused archive')
    assert start['total'] > 50000 and start['stride'] > 0
    press('up')
    wait(lambda: driver.execute('return Boolean(window.archiveKeys.release)'), 'Page Up did not read an earlier window')
    press('up', 'down')
    held = state()
    assert held['keys'] == ['PageUp', 'PageUp', 'PageDown'] and held['source'] == start['source']
    (owned / 'start-live').touch()
    wait(lambda: producer()['replies'] >= 5, 'PTY stopped while the archive read was pending')
    driver.execute('window.archiveKeys.release(); delete window.archiveKeys.release')

    def reached(row):
        view = wait(lambda: (s := state())['source'] == row and s['painted'] and s['focused'] and s,
                    f'archive did not reach source {row}')
        assert view['outer'] == start['outer'] and view['left'] == start['left']
        return view

    earlier = reached(start['source'] - start['stride'])
    press('up')
    inside = reached(earlier['source'] - earlier['stride'])
    assert inside['reads'] == earlier['reads'] == start['reads'] + 1
    driver.execute("const grid = document.getElementById('history-viewport'); grid.scrollTop = grid.scrollHeight")
    edge = wait(lambda: (s := state())['top'] == s['end'] and s['painted'] and s, 'last row in the earlier window')
    wait(lambda: producer()['replies'] >= 35, 'PTY stopped before Page Down')
    press('down')
    later = reached(edge['source'] + edge['stride'])
    assert later['reads'] == earlier['reads'] + 1 and later['top'] < later['end']
    assert later['keys'] == ['PageUp', 'PageUp', 'PageDown', 'PageUp', 'PageDown']
    count = producer()['replies']
    wait(lambda: producer()['replies'] > count, 'archive keys reached the PTY')
    (owned / 'finish-live').touch()
    wait((owned / 'tail-written').is_file, 'producer did not write the tail')
    driver.execute('delete window.__TAURI_INTERNALS__.callbacks.set')
    return {'output_rows': 65536, 'status_replies': count, 'positions': [start, earlier, inside, edge, later]}


def parked_zoom(driver, wait, env, owned, producer):
    """Keep an archive source while another tab changes both font and terminal width."""
    driver.execute("""
        const callbacks = window.__TAURI_INTERNALS__.callbacks, register = callbacks.set;
        callbacks.set = function(id, handler) {
            return register.call(this, id, reply => {
                const page = typeof reply === 'string' && reply.startsWith('{') ? JSON.parse(reply) : null;
                if (page?.rows && page.text?.includes('aether-archive-')) {
                    window.archivePage = {cols:page.cols, sources:page.rows.map(row => row.source)};
                }
                return handler(reply);
            });
        };
    """)

    def state():
        return driver.execute("""
            const get = id => document.getElementById(id);
            const viewport = get('history-viewport'), style = document.documentElement.style;
            const height = parseFloat(style.getPropertyValue('--terminal-cell-height')) || 24;
            const row = Math.floor(viewport.scrollTop / height);
            const canvas = get('history-canvas'), first = Number(canvas.dataset.firstRow);
            return {
                height, row, offset:viewport.scrollTop % height, visible:viewport.clientHeight > 0,
                painted:first <= row && row < first + parseFloat(canvas.style.height) / height,
                source:window.archivePage?.sources[row], cols:window.archivePage?.cols,
                pane:document.querySelector('#local-tab-list [aria-current=true]')?.dataset.epoch,
                width:parseInt(get('cursor-status').textContent, 10), ready:!get('input').disabled,
                open:get('terminal-history').open, fit:get('fit-size').checked,
                split:get('split-local').getAttribute('aria-pressed') === 'true'
            };
        """)

    driver.click('#show-history')
    wait(lambda: state().get('source') and state()['visible'], 'archive did not paint')
    driver.execute("""
        const sources = window.archivePage.sources;
        const row = sources.findIndex((source, i) => i >= 60 && source.column === 0);
        if (row < 0) throw new Error('archive is missing a complete middle row');
        document.getElementById('history-viewport').scrollTop = row * 24 + 4;
    """)
    first = wait(lambda: (s := state())['row'] >= 60 and s['offset'] == 4 and s['painted'] and s, 'archive scroll failed')
    assert first['height'] == 24 and not first['fit']
    driver.type('#history-find-query', '\ue00c')
    wait(lambda: not state()['open'], 'archive did not close')
    driver.type('#new-local-tab', '\ue007')
    wait(lambda: (s := state())['pane'] and s['pane'] != first['pane'] and s['ready'], 'new tab unavailable')
    (owned / 'start-live').touch()
    wait(lambda: producer()['replies'] >= 3, 'parked shell did not consume new output')
    for _ in range(4):
        old = state()['height']
        driver.execute("document.getElementById('ime-input').focus()")
        if env['GDK_BACKEND'] == 'wayland':
            subprocess.run(['wtype', '-s', '150', '-M', 'ctrl', '-k', 'equal', '-m', 'ctrl', '-s', '50'],
                           env=env, check=True, timeout=5)
        else:
            driver.keys('\ue009', '=')
            driver.command('DELETE', '/actions')
        wait(lambda: state()['height'] > old, 'font shortcut did not resize the terminal')
    driver.click('#split-local')
    wait(lambda: state()['split'], 'split layout unavailable')
    # Keep one valid old-width response in flight while Fit terminal
    # changes the PTY itself. The webview must reread the same source.
    driver.execute("""
        const original = window.fetch;
        const read = window.archiveRead = {count:0, original};
        window.fetch = async (...args) => {
            const request = original.apply(window, args);
            if (!String(args[0]).endsWith('/history_shell') || ++read.count !== 1) return request;
            const reply = await request;
            await new Promise(resolve => {read.release = resolve;});
            return reply;
        };
    """)
    driver.click('#focus-peer-pane')
    wait(lambda: driver.execute('return !!window.archiveRead.release'), 'missing returning history reply')
    assert state()['width'] == first['width']
    driver.click('#fit-size')
    wait(lambda: (s := state())['width'] != first['width'] and s['width'] == producer()['columns'],
         'terminal did not resize during the pending history read')
    assert driver.execute("""
        window.archiveRead.release();
        return window.archiveRead.count === 1;
    """), 'concurrent history requests'
    wait(lambda: (s := state())['pane'] == first['pane'] and s['ready'] and s['fit'] and
         s.get('width') and s['width'] != first['width'] and s['cols'] == s['width'], 'archive did not reflow')
    driver.click('#show-history')
    def at_source():
        s = state()
        return (s['visible'] and s['painted'] and s.get('source') == first['source'] and
                s['height'] == 30 and s['offset'] == 5 and s)

    wait(at_source, 'return changed the visible archive source')
    count = producer()['replies']
    wait(lambda: producer()['replies'] >= count + 3, 'return interrupted live output')
    restored = at_source()
    assert restored, 'subsequent updates displaced the reader'
    reads = driver.execute("""
        delete window.__TAURI_INTERNALS__.callbacks.set;
        delete window.archivePage;
        const {count, original} = window.archiveRead;
        window.fetch = original;
        delete window.archiveRead;
        return count;
    """)
    assert reads >= 2
    driver.type('#history-find-query', '\ue00c')
    (owned / 'finish-live').touch()
    wait((owned / 'tail-written').is_file, 'producer did not finish in the returning pane')
    driver.close_terminal()
    return {'original': first, 'restored': restored, 'history_reads': reads, 'live_replies': producer()['replies']}


def run(args):
    binary = args.binary.absolute()
    assert binary.is_file() and not binary.is_symlink() and digest(binary) == args.sha256
    out = args.output.absolute()
    out.mkdir(parents=True, exist_ok=False)
    (out / 'producer.py').write_text(PRODUCER)
    with tempfile.TemporaryDirectory(prefix='aether-history-selection-') as scratch, contextlib.ExitStack() as cleanup:
        owned = Path(scratch)
        env = {name: os.environ[name] for name in ('DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'PATH') if name in os.environ}
        env.update(GDK_BACKEND=args.backend, LC_ALL='C.UTF-8', LIBGL_ALWAYS_SOFTWARE='1', AETHER_AGENT_WORKSPACE='0', AETHER_STARTUP='welcome', TAURI_WEBVIEW_AUTOMATION='true')
        for name in ('HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'):
            directory = owned / name
            directory.mkdir(mode=0o700)
            env[name] = str(directory)
        if args.sparse_keys or args.page_keys:
            (owned / 'large-archive').touch()
            if args.sparse_keys:
                (owned / 'sparse-keys').touch()
            settings = Path(env['XDG_CONFIG_HOME']) / 'aether/appearance.json'
            settings.parent.mkdir(mode=0o700)
            settings.write_text(json.dumps({'theme': 'aether-default', 'preferences': {
                'font_family': 'monospace', 'font_size': 18, 'local_shell': None, 'scrollback_rows': 65536}}))
            settings.chmod(0o600)

        def spawn(command, name, environment=env, stdin=None):
            log = cleanup.enter_context((out / name).open('wb'))
            child = subprocess.Popen(command, cwd=owned, env=environment, stdin=stdin or subprocess.DEVNULL,
                                     stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(NATIVE['stop_driver'], child)
            return child

        def wait(predicate, label):
            return NATIVE['wait_for'](predicate, label, timeout=18)

        if args.backend == 'wayland':
            env.pop('DISPLAY', None)
            env.pop('XAUTHORITY', None)
            configuration = owned / 'sway.conf'
            configuration.write_text('xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n')
            sway = spawn(['sway', '--unsupported-gpu', '-c', str(configuration)], 'compositor.log', dict(
                env, WLR_BACKENDS='headless', WLR_RENDERER='pixman', WLR_LIBINPUT_NO_DEVICES='1'))

            def display():
                assert sway.poll() is None
                return next((item.name for item in Path(env['XDG_RUNTIME_DIR']).glob('wayland-*') if item.is_socket()), None)

            env['WAYLAND_DISPLAY'] = wait(display, 'private Wayland socket unavailable')
            spawn(['wtype', '-s', '600000', '-k', 'F24'], 'seat.log')
            clipboard_read = ['wl-paste', '--no-newline']
            clipboard_write = ['wl-copy', '--foreground', '--type', 'text/plain;charset=utf-8']
        else:
            assert env.get('DISPLAY') and env.get('XAUTHORITY'), 'authenticated private Xvfb required'
            clipboard_read = ['xclip', '-selection', 'clipboard', '-o']
            clipboard_write = ['xclip', '-selection', 'clipboard', '-i', '-quiet']

        def clipboard():
            result = subprocess.run(clipboard_read, env=env, capture_output=True, timeout=3)
            return result.stdout if result.returncode == 0 else None

        with socket.socket() as slot:
            slot.bind(('127.0.0.1', 0))
            port = slot.getsockname()[1]
        web = spawn(['WebKitWebDriver', '--host=127.0.0.1', f'--port={port}'], 'webdriver.log')
        driver = NATIVE['Driver'](port)
        cleanup.callback(driver.close)

        def webdriver_ready():
            assert web.poll() is None
            try:
                return driver.request('GET', '/status', timeout=1).get('ready')
            except OSError:
                return False

        def read():
            return driver.execute(READ)

        def producer():
            failure = owned / 'producer-error'
            if failure.is_file():
                raise AssertionError(failure.read_text())
            record = owned / 'producer.json'
            return json.loads(record.read_text()) if record.is_file() else None

        def select_rows():
            first = driver.execute("""
                return (async()=>{
                  const wire=window.historyFixtureProjection;
                  const {acceptHistoryProjection}=await import('./frames-v4.js');
                  const page=acceptHistoryProjection(JSON.stringify(wire),wire.owner);
                  const start=page.text.indexOf(%s), viewport=document.querySelector('#history-viewport');
                  const first=page.offsets.findIndex(bounds=>bounds[0]===start);
                  viewport.scrollIntoView({block:'center'}); viewport.scrollTop=Math.max(0,(first-1)*24);
                  return first;
                })();
            """ % json.dumps(ROWS[0]))
            assert first >= 0

            def points():
                return driver.execute("""
                    const canvas=document.querySelector('#history-canvas'), rect=canvas.getBoundingClientRect();
                    const local=%d-Number(canvas.dataset.firstRow);
                    const top={x:Math.floor(rect.left+6),y:Math.floor(rect.top+24*local+12)};
                    const bottom={x:Math.floor(rect.left+21*12+6),y:top.y+48};
                    if([top,bottom].some(point=>document.elementFromPoint(point.x,point.y)!==canvas))return null;
                    return {top,bottom};
                """ % first)

            views = wait(points, 'archive canvas did not expose both selection endpoints')
            driver.command('POST', '/actions', {'actions': [{'type': 'pointer', 'id': 'history-pointer',
                'parameters': {'pointerType': 'mouse'}, 'actions': [
                    {'type': 'pointerMove', 'origin': 'viewport', 'duration': 0, **views['top']},
                    {'type': 'pointerDown', 'button': 0},
                    {'type': 'pointerMove', 'origin': 'viewport', 'duration': 140, **views['bottom']},
                    {'type': 'pointerUp', 'button': 0}]}]})
            driver.command('DELETE', '/actions')
            return wait(lambda: (view := read())['selected'] == EXPECTED and view,
                        'archive drag did not produce exact UTF-8 selection')

        try:
            wait(webdriver_ready, 'WebKitWebDriver did not listen')
            driver.open(binary)
            wait(lambda: NATIVE['opened_page'](driver), 'embedded Aether page did not load')
            driver.command('POST', '/window/rect', {'width': 1380, 'height': 1000})
            driver.click('#open')
            wait(lambda: (state := driver.execute(NATIVE['READ']))['writable'] and state['transport'] == 'channel',
                 'local shell did not obtain a writable native Channel')
            driver.type('#input', f'{shlex.quote("/usr/bin/python3")} {shlex.quote(str(out / "producer.py"))} {shlex.quote(str(owned))}')
            driver.click('#send')
            initial = wait(producer, 'real PTY producer did not finish archive setup')
            assert initial['tty'].startswith('/dev/pts/')
            if args.parked_zoom or args.sparse_keys or args.page_keys:
                if args.parked_zoom:
                    case = 'PRODUCT.HISTORY.PARKED.ZOOM'
                    details = parked_zoom(driver, wait, env, owned, producer)
                elif args.page_keys:
                    case = 'PRODUCT.HISTORY.PAGE.KEYS'
                    details = page_keys(driver, wait, owned, producer)
                else:
                    assert initial['replies'] == 1
                    case = 'PRODUCT.HISTORY.SPARSE.KEYS'
                    details = search_sparse_keys(driver, wait, env)
                driver.close_terminal()
                wait(lambda: driver.execute(NATIVE['READ'])['status'].startswith('Terminal closed'), 'terminal did not close')
                assert digest(binary) == args.sha256
                result = {'case_id': case, 'result': 'passed', 'backend': args.backend,
                          'binary_sha256': args.sha256, 'fixture_sha256': digest(Path(__file__).resolve()), **details}
                (out / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
                print(json.dumps(result))
                return
            if args.backend == 'x11':
                narrow_find(driver, wait)
            search = search_same_page(driver, wait, env)
            # Observe the real projection once to place the native drag on its
            # visual row, which can differ from the logical text line after wraps.
            driver.execute("""
                const callbacks=window.__TAURI_INTERNALS__.callbacks, register=callbacks.set;
                callbacks.set=function(id, handler){
                  return register.call(this,id,reply=>{
                    const value=typeof reply==='string'&&reply.startsWith('{')?JSON.parse(reply):null;
                    if(value?.rows&&value.text?.includes('aether-archive-0152')){
                      window.historyFixtureProjection=value;
                      delete callbacks.set;
                    }
                    return handler(reply);
                  });
                };
            """)
            driver.click('#history-refresh')
            wait(lambda: ROWS[0] in read()['text'] and ROWS[-1] in read()['text'] and
                 driver.execute('return Boolean(window.historyFixtureProjection);'), 'seeded rows not in archive window')
            assert driver.execute('return window.historyFixtureProjection.rows.some(row => Array.isArray(row.text_offset_runs));'), \
                'the native archive did not return compact copy offsets'
            selected = select_rows()

            (owned / 'start-live').touch()
            before = wait(lambda: (live := producer()) and live['replies'] >= 3 and live, 'terminal did not answer synchronized producer')
            for selector, value in [('#cols', '52'), ('#rows', '17')]:
                driver.clear(selector)
                driver.type(selector, value)
            driver.click('#resize')
            after = wait(lambda: (live := producer()) and [live['columns'], live['rows']] == [52, 17] and live,
                         'actual PTY dimensions did not resize while output was streaming')
            after_resize = wait(lambda: (view := read())['view'] and view['width'] == 52 * 12 and view,
                                'retained archive did not reflow to the new width')
            assert after_resize['selected'] == EXPECTED, f"resize changed the selected bytes: {after_resize['selected']!r}"
            assert after_resize['label'] != selected['label']
            driver.click('#history-older')
            after_page = wait(lambda: (view := read())['label'] != after_resize['label'] and view,
                              'older page did not change the viewed archive range')
            assert after_page['selected'] == EXPECTED, f"paging changed the selected bytes: {after_page['selected']!r}"
            assert after_page['view'] and after_page['first'] == 0 and after_page['text'].splitlines()[0] != after_resize['text'].splitlines()[0]
            assert all(row in after_page['text'] for row in ROWS)

            def poison(log_name):
                selection_owner = spawn(clipboard_write, log_name, stdin=subprocess.PIPE)
                selection_owner.stdin.write(POISON)
                selection_owner.stdin.close()
                wait(lambda: clipboard() == POISON, 'private OS clipboard poison was not installed')

            poison('clipboard-poison.log')
            driver.execute("document.querySelector('#history-output').focus({preventScroll:true});")
            if args.backend == 'wayland':
                control = next(Path(env['XDG_RUNTIME_DIR']).glob('sway-ipc.*.sock'))
                with (out / 'focused-window.json').open('wb') as tree:
                    subprocess.run(['swaymsg', '-s', control, '-t', 'get_tree', '-r'], env=env, stdout=tree, check=True, timeout=5)
                driver.execute("""
                    window.historyClipEvents=[];
                    for(const name of ['keydown','copy'])document.addEventListener(name,event=>{
                      window.historyClipEvents.push({name, key:event.key, ctrl:event.ctrlKey,
                        trusted:event.isTrusted, target:event.target.id, focused:document.hasFocus()});
                    },true);
                """)
                subprocess.run(['wtype', '-M', 'ctrl', '-k', 'c', '-m', 'ctrl'], env=env, check=True, timeout=5)
            else:
                driver.command('POST', '/actions', {'actions': [{'type': 'key', 'id': 'copy-keys', 'actions': [
                    {'type': 'keyDown', 'value': '\ue009'}, {'type': 'keyDown', 'value': 'c'},
                    {'type': 'keyUp', 'value': 'c'}, {'type': 'keyUp', 'value': '\ue009'}]}]})
                driver.command('DELETE', '/actions')
            wait(lambda: clipboard() == EXPECTED.encode(), 'native clipboard did not contain the selected archive bytes')
            poison('clipboard-button-poison.log')
            if args.backend == 'wayland':
                assert driver.execute("""
                    const button=document.querySelector('#history-copy');
                    if(button.disabled)return false;
                    button.focus();
                    return document.activeElement===button;
                """)
                subprocess.run(['wtype', '-k', 'Return'], env=env, check=True, timeout=5)
            else:
                driver.click('#history-copy')
            wait(lambda: clipboard() == EXPECTED.encode(), 'explicit Copy selection did not replace the OS clipboard')
            latest = wait(lambda: (live := producer()) and live['replies'] > after['replies'] and live, 'PTY queries did not continue after paging')
            assert all(before[key] == after[key] == latest[key] for key in ('pid', 'birth', 'tty'))
            assert after['replies'] > before['replies']
            assert read()['label'] == after_page['label'] and read()['selected'] == EXPECTED

            # The producer accepts only DSR responses. A shortcut leaking
            # Page Up/Down into the PTY would fail its next exchange.
            driver.execute("document.querySelector('#history-viewport').focus();")
            def jump(key, code):
                if args.backend == 'wayland':
                    subprocess.run(['wtype', '-M', 'alt', '-k', key, '-m', 'alt'],
                                   env=env, check=True, timeout=5)
                else:
                    driver.keys('\ue00a', code)

            def at_boundary(end):
                return driver.execute("""
                    const viewport=document.querySelector('#history-viewport');
                    const output=document.querySelector('#history-output');
                    return document.activeElement===viewport&&[viewport,output].every(surface=>
                      arguments[0]?Math.abs(surface.scrollHeight-surface.clientHeight-surface.scrollTop)<=1:
                      surface.scrollTop===0);
                """, [end])

            jump('Page_Up', '\ue00e')
            first = wait(lambda: (view := read())['text'].startswith('aether-archive-0000') and
                         'archived rows 1–' in view['label'] and at_boundary(False) and view,
                         'Alt+PageUp did not reach the first retained row')
            wait(lambda: producer()['replies'] >= latest['replies'] + 24,
                 'PTY stopped replying during archive navigation')
            assert read()['label'] == first['label'], 'reading the first page followed live output'
            jump('Page_Down', '\ue00f')
            last = wait(lambda: 'AETHER_LIVE_UPDATE_' in (view := read())['text'] and
                        '· 0 newer rows skipped' in view['label'] and at_boundary(True) and view,
                        'Alt+PageDown did not reach the latest archived row')
            count = producer()['replies']
            wait(lambda: producer()['replies'] > count, 'archive keys reached the live PTY')

            (owned / 'finish-live').touch()
            wait((owned / 'tail-written').is_file, 'producer did not write the tail')

            def live_tail():
                driver.click('#copy-visible')
                return 'AETHER_LIVE_TAIL_AFTER_HISTORY' in read()['text']

            wait(live_tail, 'same live terminal did not paint final producer output')
            driver.close_terminal()
            wait(lambda: driver.execute(NATIVE['READ'])['status'].startswith('Terminal closed'), 'terminal did not close')
        except Exception:
            (owned / 'finish-live').touch()
            with contextlib.suppress(RuntimeError, OSError):
                (out / 'last-state.json').write_text(json.dumps(read(), indent=2) + '\n')
                events = driver.execute('return window.historyClipEvents ?? [];')
                (out / 'clipboard-events.json').write_text(json.dumps(events, indent=2) + '\n')
                if current_clipboard := clipboard():
                    (out / 'last-clipboard').write_bytes(current_clipboard)
            raise

    assert digest(binary) == args.sha256
    result = {'case_id': 'PRODUCT.HISTORY.001.NATIVE.001', 'result': 'passed', 'backend': args.backend,
              'binary_sha256': args.sha256, 'selected_text': EXPECTED, 'clipboard_hex': EXPECTED.encode().hex(),
              'actual_pty_before_resize': before, 'actual_pty_after_resize': after, 'actual_pty_after_paging': latest,
              'anchored_archive_range_after_resize': after_resize['label'], 'older_archive_range': after_page['label'],
              'compact_copy_offsets_received': True,
              'same_page_history_search': search,
              'archive_boundaries_during_output': [first['label'], last['label']],
              'selection_survived_reflow_and_paging': True, 'native_clipboard_poison_replaced': True,
              'both_copy_shortcut_and_visible_button_write_exact_bytes': True,
              'archive_stayed_off_live_until_explicit_snapshot': True, 'same_pty_final_output_painted': True,
              'fixture_sha256': digest(Path(__file__).resolve())}
    (out / 'result.json').write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--backend', required=True, choices=('x11', 'wayland'))
    parser.add_argument('--output', type=Path, required=True)
    journey = parser.add_mutually_exclusive_group()
    journey.add_argument('--sparse-keys', action='store_true', help='check rapid F3 steps in 65,536 colored output rows')
    journey.add_argument('--page-keys', action='store_true', help='page through 65,536 colored rows during live output')
    journey.add_argument('--parked-zoom', action='store_true', help='restore an archive after zooming another split pane')
    run(parser.parse_args())
