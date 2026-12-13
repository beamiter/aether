#!/usr/bin/env python3
"""Exact-binary native WebKit terminal font, shell and retention persistence smoke."""
import argparse
import contextlib
import hashlib
import json
import os
import runpy
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
F = runpy.run_path(str(HERE / "test-two-local-webkit.py"))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def sha(path):
    result=hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):
            result.update(chunk)
    return result.hexdigest()


METRICS = r"""
const canvas=document.querySelector('main canvas'), ctx=canvas.getContext('2d');
const root=getComputedStyle(document.documentElement), ime=getComputedStyle(document.querySelector('#ime-input'));
const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
let ink=0, hash=2166136261;
const bg=pixels.slice(0,4);
for(let i=0;i<pixels.length;i+=4){
 if(pixels[i]!==bg[0]||pixels[i+1]!==bg[1]||pixels[i+2]!==bg[2])ink++;
 hash=Math.imul(hash^pixels[i],16777619);
 hash=Math.imul(hash^pixels[i+1],16777619);
 hash=Math.imul(hash^pixels[i+2],16777619);
}
return {width:canvas.width,height:canvas.height,css_width:parseFloat(canvas.style.width),css_height:parseFloat(canvas.style.height),
 cell_width:parseFloat(root.getPropertyValue('--terminal-cell-width'))||12,
 cell_height:parseFloat(root.getPropertyValue('--terminal-cell-height'))||24,
 family:ime.fontFamily,size:ime.fontSize,line_height:ime.lineHeight,paint_hash:hash>>>0,ink,
 status:document.querySelector('#appearance-status').textContent,
 values:Object.fromEntries(['family','size','local-shell','scrollback'].map(name=>[name,document.querySelector('#terminal-'+(name==='family'?'font-family':name==='size'?'font-size':name)).value]))};
"""


def run(args):
    binary=args.binary.absolute()
    require(binary.is_file() and not binary.is_symlink() and os.access(binary,os.X_OK),"regular executable required")
    require(sha(binary)==args.sha256,"unexpected native binary SHA")
    args.output.mkdir(parents=True,exist_ok=False)
    evidence={"binary_sha256":args.sha256,"backend":args.backend,"checks":[]}
    with tempfile.TemporaryDirectory(prefix="aether-prefs-") as temp, contextlib.ExitStack() as cleanup:
        owned=Path(temp)
        env={key:os.environ[key] for key in ['PATH','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS'] if key in os.environ}
        env.update(GDK_BACKEND=args.backend,LC_ALL='C.UTF-8',LIBGL_ALWAYS_SOFTWARE='1',AETHER_AGENT_WORKSPACE='0', AETHER_STARTUP='welcome', TAURI_WEBVIEW_AUTOMATION='true')
        for key in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME','XDG_RUNTIME_DIR']:
            path=owned/key;path.mkdir(mode=0o700);env[key]=str(path)
        def spawn(command,name,environment=None):
            log=cleanup.enter_context((args.output/name).open('wb'))
            process=subprocess.Popen(command,cwd=owned,env=environment or env,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
            cleanup.callback(F['stop_driver'],process)
            return process
        wait=lambda predicate,label:F['wait_for'](predicate,label,timeout=20)
        if args.backend=='wayland':
            env.pop('DISPLAY',None);env.pop('XAUTHORITY',None)
            config=owned/'sway.conf';config.write_text('xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n')
            sway=spawn(['sway','--unsupported-gpu','-c',str(config)],'sway.log',dict(env,WLR_BACKENDS='headless',WLR_RENDERER='pixman',WLR_LIBINPUT_NO_DEVICES='1'))
            def display():
                require(sway.poll() is None,'compositor exited')
                return next((path.name for path in Path(env['XDG_RUNTIME_DIR']).glob('wayland-*') if path.is_socket()),None)
            env['WAYLAND_DISPLAY']=wait(display,'Wayland display unavailable')
            spawn(['wtype','-s','600000','-k','F24'],'seat.log')
        else:
            require(env.get('DISPLAY') and env.get('XAUTHORITY'),'authenticated private Xvfb required')
        with socket.socket() as slot:
            slot.bind(('127.0.0.1',0));port=slot.getsockname()[1]
        web=spawn(['WebKitWebDriver','--host=127.0.0.1',f'--port={port}'],'webdriver.log')
        driver=F['Driver'](port)
        def ready():
            require(web.poll() is None,'WebDriver exited')
            try:return driver.request('GET','/status',timeout=1).get('ready')
            except OSError:return False
        wait(ready,'WebDriver unavailable')
        cleanup.callback(driver.close)
        def diagnostics():
            if driver.session:
                try:
                    (args.output/'last-state.json').write_text(json.dumps({'metrics':driver.execute(METRICS),'terminal':driver.execute(F['READ'])},ensure_ascii=False,indent=2)+'\n')
                except (OSError, RuntimeError, ValueError) as error:
                    (args.output/'diagnostic-error.txt').write_text(str(error)+'\n')
        cleanup.callback(diagnostics)
        def open_shell(new=False):
            driver.click('#new-local-tab' if new else '#open')
            wait(lambda:driver.execute(F['READ'])['writable'],'local PTY unavailable')
        def command(text):
            driver.type('#input',text);driver.click('#send')
            wait(lambda:not driver.execute(F['READ'])['draft'],'input did not settle')
        def visible():
            driver.click('#copy-visible')
            return driver.execute(F['READ'])['dump']
        def appearance():
            driver.click('#appearance-open')
            wait(lambda:driver.execute("return !document.querySelector('#terminal-preferences-apply').disabled"),'appearance load pending')
        driver.open(binary)
        open_shell()
        command("printf 'FONT_%s\\n' WITNESS")
        wait(lambda:'FONT_WITNESS' in visible(),'paint witness missing')
        before=driver.execute(METRICS)
        require(before['size']=='18px' and before['cell_height']==24,'default terminal metrics changed')
        driver.execute("document.querySelector('#ime-input').focus()")
        def zoom_key(key):
            if args.backend=='wayland':
                keysym={'=':'equal','-':'minus'}.get(key,key)
                subprocess.run(['wtype','-M','ctrl','-k',keysym,'-m','ctrl'],env=env,check=True,timeout=5)
            else:
                driver.command('POST','/actions',{'actions':[{'type':'key','id':'terminal-font','actions':[
                    {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':key},
                    {'type':'keyUp','value':key},{'type':'keyUp','value':'\ue009'}]}]})
        for key,size in [('=','19px'),('-','18px'),('=','19px'),('0','18px')]:
            zoom_key(key)
            wait(lambda expected=size:driver.execute(METRICS)['size']==expected,'terminal font shortcut did not update the IME size')
        require('FONT_WITNESS' in visible(),'zoom changed the active terminal')
        evidence['checks'].append('keyboard_zoom_in_out_reset_in_current_pty')
        proof=owned/'shell proof'
        shell=owned/'custom shell'
        shell.write_text('#!/bin/sh\nprintf launched\\n >> '+shlex.quote(str(proof))+'\nexec /bin/sh -i\n')
        shell.chmod(0o700)
        appearance()
        for selector,value in [('#terminal-font-family','DejaVu Sans Mono'),('#terminal-font-size','22'),('#terminal-local-shell',str(shell)),('#terminal-scrollback','0')]:
            driver.clear(selector);driver.type(selector,value)
        driver.click('#terminal-vim-workbench')
        driver.click('#terminal-preferences-apply')
        wait(lambda:driver.execute(METRICS)['status'].startswith('Saved.'),'preferences failed to save')
        after=driver.execute(METRICS)
        require(after['size']=='22px' and after['cell_height']==30 and after['line_height']=='30px','IME font/line metrics stale')
        require('DejaVu Sans Mono' in after['family'],'IME family stale')
        require(after['css_height']!=before['css_height'] and after['paint_hash']!=before['paint_hash'] and after['ink']>0,'active canvas was not resized/repainted')
        evidence.update(before=before,after=after)
        evidence['checks'].append('normal_ui_font_size_family_active_canvas_paint_and_ime')
        driver.click('#appearance-close')
        open_shell(new=True)
        wait(lambda:proof.exists() and 'launched' in proof.read_text(),'selected native shell did not launch')
        command("printf 'OLD_PREF_LINE\\n%.0s' $(seq 1 80); printf 'PREF_%s\\n' DONE")
        wait(lambda:'PREF_DONE' in visible(),'new shell output missing')
        driver.click('#history-refresh')
        wait(lambda:'no archived rows' in driver.execute("return document.querySelector('#history-label').textContent"),'history did not report empty archive')
        history=driver.execute("return {status:document.querySelector('#history-label').textContent,text:document.querySelector('#history-output').value}")
        require('no archived rows' in history['status'] and history['text']=='','scrollback0 retained archive output')
        evidence['history']=history
        evidence['checks'].append('future_local_pty_selected_shell_and_scrollback_zero')
        saved=Path(env['XDG_CONFIG_HOME'])/'aether/appearance.json'
        evidence['persisted']=json.loads(saved.read_text())
        require(set(evidence['persisted']['preferences'])=={'font_family','font_size','local_shell','scrollback_rows'},
                'the previous version cannot read this appearance file')
        extra=saved.with_name('workbench.json')
        require(extra.stat().st_mode & 0o777==0o600 and json.loads(extra.read_text())['vim_workbench'] is True,
                'missing private workbench preferences')
        driver.close()
        if args.previous:
            previous=args.previous.resolve(strict=True)
            evidence['previous_sha256']=sha(previous)
            require(evidence['previous_sha256']!=args.sha256,'two different builds required')
            driver.open(previous)
            appearance()
            require(driver.execute("return !document.querySelector('#terminal-vim-workbench')"),
                    'supply a build preceding Vim integration')
            require(driver.execute(METRICS)['values']==after['values'],'previous release lost basic appearance settings')
            driver.click('#appearance-close')
            count=proof.read_text().count('launched')
            open_shell()
            wait(lambda:proof.read_text().count('launched')>count,'previous release ignored the custom shell')
            driver.close()
            require(sha(previous)==evidence['previous_sha256'],'previous binary changed during native smoke')
            evidence['checks'].append('previous_release_preserves_preferences_and_starts_saved_shell')
        driver.open(binary)
        appearance()
        require(driver.execute("return document.querySelector('#terminal-vim-workbench').checked"),
                'Vim integration preference did not survive restart')
        restarted=driver.execute(METRICS)
        require(restarted['values']['family']=='DejaVu Sans Mono' and restarted['values']['size']=='22' and restarted['values']['local-shell']==str(shell) and restarted['values']['scrollback']=='0','preferences failed real process restart')
        require(restarted['size']=='22px','startup IME metrics stale after restart')
        driver.click('#appearance-close')
        count=proof.read_text().count('launched')
        open_shell()
        wait(lambda:proof.read_text().count('launched')>count,'restart did not launch persisted shell')
        evidence['restarted']=restarted
        evidence['checks'].append('private_profile_process_restart_persistence_and_native_shell')
        require(sha(binary)==args.sha256,'binary changed during native smoke')
        (args.output/'summary.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
        print('terminal_preferences_native=passed '+args.backend+' '+args.sha256,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary',type=Path,required=True)
    parser.add_argument('--previous',type=Path,help='also open a real pre-Vim-workbench preferences reader')
    parser.add_argument('--sha256',required=True)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--output',type=Path,required=True)
    run(parser.parse_args())
