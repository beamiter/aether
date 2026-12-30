#!/usr/bin/python3
"""Real keyboard → Fcitx5 Pinyin → GTK3 → WebKitGTK → Aether Find.

Run with x11, wayland or x11-xim. The launcher isolates the display, D-Bus,
profile and dictionary. The IDE receives local snapshots only.
"""
import contextlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
PROFILE = """[Groups/0]
Name=Default
Default Layout=us
DefaultIM=pinyin

[Groups/0/Items/0]
Name=keyboard-us

[Groups/0/Items/1]
Name=pinyin

[GroupOrder]
0=Default
"""

# Keep observations separate from input. No JS edits, keyboard dispatch or
# composition injection. Observe the event target even after its retirement.
INSTALL = r"""
(() => {
  const get = name => document.getElementById('codex-ide-' + name);
  const calls = [];
  document.getElementById('workspace-nav').hidden = false;
  const ide = codex.installCodexIde(document, async name => {
    if (name !== 'codex_ide_snapshot') calls.push(name);
    return null;
  });
  let revision = 0, editor, generation = 0;
  const events = [];
  window.render = (thread_id, root='/test', lease=1) => {
    ide.render({lease,snapshot:{revision:++revision, root, thread_id, ready:true, running:false,
      status:'Ready', threads:[], entries:[
        {id:1,kind:'user',paths:[],text:'你好 你好'},
        {id:2,kind:'assistant',paths:[],text:'中国'}
      ]}});
    observe();
  };
  function observe() {
    if (editor === get('find')) return;
    editor = get('find');
    const id = ++generation;
    for (const type of ['compositionstart','compositionupdate','compositionend','input','keydown']) {
      editor.addEventListener(type, e => {
        if (type === 'keydown' && !e.ctrlKey) return;
        events.push([id,type,e.inputType || e.key || '',e.data || '',e.isTrusted,e.target !== get('find')]);
      });
    }
  }
  window.state = () => {
    observe();
    return {
      generation, events, calls, focused:document.hasFocus(),
      fields:get('find-bar').querySelectorAll('input').length,
      preedit:get('find').value.replace(/\s/g,''),
      focus:document.activeElement.id.replace('codex-ide-', ''),
      query:get('find').value, status:get('find-status').textContent,
      hidden:get('find-bar').hidden, recent:!get('find-recent').disabled,
      composing:get('find-case').disabled, next:!get('find-next').disabled,
      draft:get('input').value, hits:get('entries').querySelectorAll('[data-find-current]').length
    };
  };
  window.reopen = () => {
    render('alpha', '/test', 2);
    ide.show();
  };
  render('alpha');
  ide.show();
})()
"""


def wait_for(probe, label, timeout=8):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(.015)
    raise RuntimeError("timeout waiting for " + label)


def stop(process):
    process.terminate()
    try:
        process.wait(3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def session(backend, root):
    with contextlib.ExitStack() as stack:
        def spawn(*command):
            process = subprocess.Popen(command, cwd=root)
            stack.callback(stop, process)
            return process

        if backend == 'wayland':
            config = root / 'sway.conf'
            config.write_text('xwayland disable\noutput * resolution 1280x900\n'
                              'seat seat0 fallback true\nfocus_follows_mouse no\n')
            os.environ.update(WLR_BACKENDS='headless', WLR_RENDERER='pixman', WLR_LIBINPUT_NO_DEVICES='1')
            spawn('sway', '--unsupported-gpu', '-c', config)
            os.environ['WAYLAND_DISPLAY'] = wait_for(
                lambda: next((s.name for s in root.glob('wayland-*') if s.is_socket()), None), 'Sway')
            ipc = wait_for(lambda: next(root.glob('sway-ipc.*.sock'), None), 'Sway IPC')
            spawn('wtype', '-k', 'F24', '-s', '600000')
            wait_for(lambda: any(device['type'] == 'keyboard' for device in json.loads(
                subprocess.check_output(['swaymsg', '-s', ipc, '-t', 'get_inputs'], timeout=3))), 'keyboard')

        config = Path(os.environ['XDG_CONFIG_HOME']) / 'fcitx5'
        (config / 'conf').mkdir(parents=True)
        (config / 'profile').write_text(PROFILE)
        (config / 'config').write_text('[Behavior]\nActiveByDefault=True\nPreeditEnabledByDefault=True\n')
        (config / 'conf/pinyin.conf').write_text('CloudPinyinEnabled=False\nPreeditMode="Composing pinyin"\n')
        (config / 'conf/xim.conf').write_text('UseOnTheSpot=True\n')
        xim = backend == 'x11-xim'
        fcitx = spawn('fcitx5', '-D', '--disable=dbus' if xim else '--disable=xim,waylandim')
        if xim:
            wait_for(lambda: b'@server=fcitx' in subprocess.check_output(
                ['xprop', '-root', 'XIM_SERVERS'], timeout=3), 'Fcitx XIM')
        else:
            # Calling fcitx5-remote before name acquisition can auto-start a
            # second daemon. Ask the bus itself, without activating a service.
            from gi.repository import Gio, GLib
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

            def registered():
                if fcitx.poll() is not None:
                    raise RuntimeError('Fcitx exited before acquiring its bus name')
                return bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                                     'org.freedesktop.DBus', 'NameHasOwner',
                                     GLib.Variant('(s)', ('org.fcitx.Fcitx5',)), None,
                                     Gio.DBusCallFlags.NO_AUTO_START, 2000, None).unpack()[0]

            wait_for(registered, 'Fcitx D-Bus')
        exercise(backend)
        if fcitx.poll() is not None:
            raise RuntimeError('Fcitx exited during test')


def exercise(backend):
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('WebKit2', '4.1')
    from gi.repository import Gtk, WebKit2

    html, bundle = runpy.run_path(str(HERE / 'test-codex-ide-webkit.py'))['fixture']()
    window = Gtk.Window()
    window.set_default_size(1080, 720)
    web = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    window.add(web)
    window.show_all()
    web.grab_focus()
    window.get_display().sync()
    display = window.get_display().__gtype__.name
    expected = 'GdkWaylandDisplay' if backend == 'wayland' else 'GdkX11Display'
    if display != expected:
        raise RuntimeError('wrong display ' + display)
    print(backend, display, 'WebKitGTK', WebKit2.get_major_version(), WebKit2.get_minor_version(),
          WebKit2.get_micro_version(), flush=True)
    if backend != 'wayland':
        subprocess.run(['xdotool', 'windowfocus', '--sync', str(window.get_window().get_xid())],
                       check=True, timeout=5)

    def pump():
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)

    def js(source):
        response = []
        web.evaluate_javascript(source, -1, None, None, None, lambda view, result: response.append(result))
        wait_for(lambda: pump() or response, 'JavaScript')
        return web.evaluate_javascript_finish(response[0]).to_string()

    def keys(*chords, before_space=None):
        if backend == 'wayland':
            command = ['wtype', '-s', '100']
            for chord in chords:
                *mods, key = chord.split('+')
                for mod in mods:
                    command.extend(['-M', mod])
                command.extend(['-k', key])
                for mod in reversed(mods):
                    command.extend(['-m', mod])
                command.extend(['-s', '55'])
            if before_space:
                # Keep the same Wayland keyboard and keymap through candidate
                # selection. An empty stdin segment blocks until we close it.
                command.extend(['-', '-k', 'space', '-s', '55'])
        else:
            command = ['xdotool', 'key', '--clearmodifiers', '--delay', '85', *chords]
        gated = backend == 'wayland' and before_space is not None
        process = subprocess.Popen(command, stdin=subprocess.PIPE if gated else None)
        try:
            if gated:
                before_space()
                process.stdin.close()
            wait_for(lambda: pump() or process.poll() is not None, 'native keys')
            if process.returncode:
                raise RuntimeError('key injection failed')
        finally:
            if process.poll() is None:
                stop(process)
            if process.stdin:
                process.stdin.close()
        if before_space and not gated:
            before_space()
            keys('space')

    def state():
        data = json.loads(js('JSON.stringify(state())'))
        if data['calls'] not in ([], ['codex_ide_close']) or any(not event[4] for event in data['events']):
            raise AssertionError(data)
        return data

    def expect(**wanted):
        def matched():
            data = state()
            return data if all(data[k] == v for k, v in wanted.items()) else None
        return wait_for(matched, str(wanted), 4)

    def check_preedit(text, status, hits):
        data = expect(preedit=text, composing=True, focus='find', status=status,
                      next=False, recent=False, hits=hits)
        types = [e[1] for e in data['events'] if e[0] == data['generation']]
        if not all(kind in types for kind in ('compositionstart', 'compositionupdate', 'input')):
            raise AssertionError(data)
        return data['query']

    def preedit(text, status, hits):
        keys(*text)
        check_preedit(text, status, hits)

    def commit(pinyin, text, status, draft='', refresh=False):
        def check():
            original = check_preedit(pinyin, '', 0)
            if refresh:
                js("render('alpha')")
                expect(generation=1, composing=True, focus='find', query=original, status='')
        keys(*pinyin, before_space=check)
        data = expect(query=text, status=status, hits=1, next=True, composing=False, recent=False)
        events = [e for e in data['events'] if e[0] == data['generation']]
        if not any(e[1] == 'compositionend' for e in events) or not any(
                e[1] == 'input' and e[3] == text for e in events):
            raise AssertionError(events)
        for command, change, value in [('ctrl+z', 'historyUndo', ''), ('ctrl+shift+z', 'historyRedo', text)]:
            keys(command)
            data = expect(query=value, status=status if value else '', hits=int(bool(value)),
                          focus='find', draft=draft, composing=False, recent=False)
            if [data['generation'], 'input', change, '', True, False] not in data['events']:
                raise AssertionError(data)
        print('PASS', backend, text, 'commit + historyUndo + historyRedo', flush=True)

    loaded = []
    web.connect('load-changed', lambda view, event: loaded.append(event))
    web.load_html(html, (HERE.parent / 'web/index.html').as_uri())
    wait_for(lambda: pump() or WebKit2.LoadEvent.FINISHED in loaded, 'WebKit load', 15)
    js(bundle + '\n;' + INSTALL)
    try:
        expect(focus='input', focused=True)
        if backend != 'x11-xim':
            wait_for(lambda: pump() or subprocess.check_output(['fcitx5-remote', '-n'], timeout=3).strip() == b'pinyin',
                     'active Pinyin engine')
        keys(*'zhongguo', 'space')
        expect(draft='中国', focus='input')
        keys('ctrl+f')
        expect(focus='find', hidden=False, generation=1)
        keys('ctrl+z')
        expect(query='', draft='中国', focus='find')
        commit('nihao', '你好', '1 / 2', draft='中国', refresh=True)
        keys('Return')
        expect(recent=True, status='2 / 2')
        keys('ctrl+f')
        preedit('zhong', '2 / 2', 1)
        js("render('beta')")
        expect(generation=2, focus='entries', hidden=True, query='', status='', hits=0, recent=False)
        keys('ctrl+f')
        expect(focus='find', hidden=False, composing=False, draft='')
        for count, chord in enumerate(['ctrl+z', 'ctrl+z', 'ctrl+shift+z', 'ctrl+shift+z'], 1):
            keys(chord)
            wait_for(lambda: sum(e[:2] == [2, 'keydown'] and e[2].lower() == 'z'
                                 for e in state()['events']) == count, chord)
            current = expect(query='', status='', hits=0, recent=False, focus='find', draft='')
            if any(e[0] == 2 and e[1] != 'keydown' for e in current['events']):
                raise AssertionError(current)
        commit('zhongguo', '中国', '1 / 1')
        keys('ctrl+g')
        expect(focus='match-number')
        keys('Escape')
        expect(focus='find', query='中国', status='1 / 1')
        keys('ctrl+f')
        preedit('nihao', '1 / 1', 1)
        js("document.getElementById('codex-ide-find-clear').click()")
        cleared = expect(generation=3, fields=1, focus='find', query='', status='', hits=0, recent=False, composing=False)
        late = [e[1] for e in cleared['events'] if e[0] == 2 and e[5]]
        if 'compositionend' not in late or 'input' not in late:
            raise AssertionError(('missing native late commit on retired editor', cleared))
        print('retired editor native events', late, flush=True)
        commit('nihao', '你好', '1 / 2')
        keys('Escape')
        expect(hidden=True, focus='find-toggle', query='')
        js("render('alpha')")
        expect(generation=4, focus='find-toggle', draft='中国', query='', recent=False, hits=0)
        keys('ctrl+f')
        expect(focus='find', hidden=False)
        keys('ctrl+shift+z')
        expect(query='', draft='中国', recent=False, hits=0)
        js("render('alpha', '/other')")
        expect(generation=5, focus='entries', hidden=True, draft='', query='', recent=False, hits=0)
        keys('ctrl+f')
        preedit('zhong', '', 0)
        js("document.getElementById('codex-ide-close').click()")
        expect(generation=6, focus='open', hidden=True, draft='', query='', recent=False, hits=0,
               calls=['codex_ide_close'])
        js('reopen()')
        expect(generation=7, focus='input', draft='', hidden=True, calls=['codex_ide_close'])
        keys('ctrl+f')
        expect(focus='find', query='', status='', recent=False, composing=False)
        keys('ctrl+z', 'ctrl+shift+z')
        expect(focus='find', query='', status='', recent=False, draft='')
        commit('zhongguo', '中国', '1 / 1')
        print('PASS', backend, 'focus + preedit switch + clear + project + new session', flush=True)
    except Exception:
        print(json.dumps(state(), ensure_ascii=False), file=sys.stderr)
        raise
    finally:
        window.destroy()


def launch(backend):
    with tempfile.TemporaryDirectory(prefix='find-ime-', dir='/tmp') as directory:
        root = Path(directory)
        env = os.environ.copy()
        for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS',
                    'SWAYSOCK', 'XAUTHORITY', 'AT_SPI_BUS_ADDRESS', 'DBUS_STARTER_ADDRESS'):
            env.pop(key, None)
        for key in ('HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME'):
            (root / key).mkdir(mode=0o700)
            env[key] = str(root / key)
        env.update(XDG_RUNTIME_DIR=directory, LC_ALL='C.UTF-8', LIBGL_ALWAYS_SOFTWARE='1',
                   GDK_BACKEND=backend.split('-')[0], GTK_IM_MODULE='xim' if backend == 'x11-xim' else 'fcitx',
                   XMODIFIERS='@im=fcitx')
        command = ['dbus-run-session', '--']
        if backend != 'wayland':
            command.extend(['xvfb-run', '-a'])
        subprocess.run([*command, sys.executable, __file__, backend, '--private'], env=env, check=True)


if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in ('x11', 'wayland', 'x11-xim') or sys.argv[2:] not in ([], ['--private']):
        sys.exit('usage: test-codex-find-fcitx5.py x11|wayland|x11-xim')
    if sys.argv[2:] == ['--private']:
        session(sys.argv[1], Path(os.environ['XDG_RUNTIME_DIR']))
        print('PASS', sys.argv[1], flush=True)
    else:
        launch(sys.argv[1])
