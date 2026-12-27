#!/usr/bin/env python3
"""Normal WebKit UI: one Close Marked review, atomic cancel and exact cleanup."""
import argparse
import contextlib
import hashlib
import json
import os
import runpy
import shlex
import signal
import socket
import subprocess
import tempfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
native=runpy.run_path(str(HERE/'test-two-local-webkit.py'))
wait=native['wait_for']


def digest(path):
    result=hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):
            result.update(chunk)
    return result.hexdigest()


def exercise(driver,owned,output=None):
    jobs=[]
    def state():
        return driver.execute("""
          return {writable:!document.querySelector('#input').disabled&&!document.querySelector('#send').disabled,
            draft:document.querySelector('#input').value,status:document.querySelector('#status').textContent,
            review:document.querySelector('#terminal-close-review').open,focused:document.activeElement?.id,
            detail:document.querySelector('#terminal-close-detail').textContent,
            panes:[...document.querySelectorAll('#terminal-close-detail .close-pane')].map(row=>({
              label:row.querySelector('.close-pane-name').textContent,
              status:row.querySelector('.close-pane-state').textContent,
              reviewed:row.dataset.review==='required'})),
            close_enabled:!document.querySelector('#local-tab-close-marked').disabled,
            current:document.querySelector('#local-tab-list [aria-current]')?.dataset.epoch??null,
            tabs:[...document.querySelectorAll('#local-tab-list button[data-epoch]')].map(tab=>({id:tab.dataset.epoch,label:tab.textContent})),
            layout:localStorage.getItem('aether.mixed-workspace-layout.v1')};
        """)
    def send(command):
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'native input did not settle')
    def alive(identity):
        try:
            fields=Path(f'/proc/{identity[0]}/stat').read_text().rsplit(') ',1)[1].split()
            return fields[19]==identity[1] and fields[0] not in ('Z','X','x')
        except (OSError,ValueError,IndexError):return False
    def owned_tty_roots():
        roots=set();marker=('XDG_CONFIG_HOME='+str(owned/'XDG_CONFIG_HOME')).encode()+b'\x00'
        for proc in Path('/proc').iterdir():
            if not proc.name.isdigit():continue
            try:
                pid=int(proc.name)
                fields=(proc/'stat').read_text().rsplit(') ',1)[1].split()
                if int(fields[2])==pid and int(fields[3])==pid and int(fields[4])!=0 and marker in (proc/'environ').read_bytes():
                    roots.add((pid,fields[19]))
            except (OSError,ValueError,IndexError):continue
        return roots
    def identity(name):
        path=owned/(name+'.pid')
        send('printf "%s" "$$" > '+shlex.quote(str(path)))
        wait(lambda:path.exists() and path.stat().st_size>0,'shell identity missing')
        return native['shell_identity'](path)
    def new_shell(first=False):
        old=state()['current']
        driver.type('#open' if first else '#new-local-tab','\ue007')
        wait(lambda:state()['writable'] and state()['current']!=old,'new local shell unavailable')
        return state()['current']
    def mark():
        driver.type('#local-tab-mark','\ue007')
        wait(lambda:any(tab['id']==state()['current'] and '★' in tab['label'] for tab in state()['tabs']),'tab mark missing')
    try:
        survivor_tab=new_shell(first=True);survivor=identity('pinned-survivor')
        driver.type('#local-tab-pin','\ue007');mark()
        wait(lambda:any(tab['id']==survivor_tab and '📌' in tab['label'] for tab in state()['tabs']),'tab pin missing')
        old_ttys=owned_tty_roots()
        idle_tab=new_shell()
        idle=wait(lambda:next(iter(owned_tty_roots()-old_ttys),None),'idle native PTY identity missing')
        assert len(owned_tty_roots()-old_ttys)==1,'ambiguous idle fixture PTY'
        mark()
        busy_tab=new_shell();busy=identity('busy-marked');mark()
        job_file=owned/'marked-busy-job.pid'
        send('sh -c '+shlex.quote('printf "%s" "$$" > '+shlex.quote(str(job_file))+'; exec sleep 600'))
        wait(lambda:job_file.exists() and job_file.stat().st_size>0,'foreground job missing')
        job=native['shell_identity'](job_file);jobs.append(job)
        native['click_tab'](driver,survivor_tab)
        wait(lambda:state()['current']==survivor_tab and state()['writable'],'pinned survivor not active')
        forbidden=owned/'unsubmitted-survivor-draft'
        draft='touch '+shlex.quote(str(forbidden))
        driver.type('#input',draft)
        before=state()
        wait(lambda:state()['close_enabled'],'Close Marked disabled')
        driver.type('#local-tab-close-marked','\ue007')
        wait(lambda:state()['review'],'grouped running-work review missing')
        review=state()
        assert review['focused']=='terminal-close-cancel',review
        assert review['panes']==[
            {'label':f'Shell {idle_tab}','status':'Idle','reviewed':False},
            {'label':f'Shell {busy_tab}','status':'Review','reviewed':True}
        ],review
        assert f'Shell {idle_tab}' in review['detail'] and f'Shell {busy_tab}' in review['detail'],review
        assert f'Shell {survivor_tab}' not in review['detail'],review
        assert f'Shell {idle_tab} —' not in review['detail'] and f'Shell {busy_tab} —' in review['detail'],review
        assert all(alive(item) for item in [survivor,idle,busy,job]),'preparation destructively closed a PTY'
        driver.type('#terminal-close-cancel','\ue007')
        wait(lambda:not state()['review'] and state()['close_enabled'],'batch cancellation not settled')
        cancelled=state()
        assert not cancelled['panes'] and not cancelled['detail'],'review labels were retained after cancel'
        assert cancelled['tabs']==before['tabs'] and cancelled['layout']==before['layout'],cancelled
        assert cancelled['draft']==draft and cancelled['current']==survivor_tab and cancelled['writable'],cancelled
        assert all(alive(item) for item in [survivor,idle,busy,job]),'cancel retired a selected identity'
        assert not forbidden.exists(),'review submitted survivor draft'
        driver.type('#local-tab-close-marked','\ue007')
        wait(lambda:state()['review'],'second grouped review missing')
        driver.type('#terminal-close-confirm','\ue007')
        wait(lambda:not alive(idle) and not alive(busy),'confirmed marked shell identities survived')
        wait(lambda:not alive(job),'foreground job survived exact marked shell cleanup')
        wait(lambda:len(state()['tabs'])==1 and state()['current']==survivor_tab and state()['writable'],'pinned active survivor was not retained')
        closed=state()
        assert '📌' in closed['tabs'][0]['label'] and '★' in closed['tabs'][0]['label'],closed
        assert closed['draft']==draft and alive(survivor) and not forbidden.exists(),closed
        driver.clear('#input')
        proof=owned/'survivor-still-writable'
        send('printf "%s" "$$" > '+shlex.quote(str(proof)))
        wait(lambda:proof.exists() and proof.stat().st_size>0,'survivor input failed after batch cleanup')
        assert native['shell_identity'](proof)==survivor,'survivor was replaced'
        evidence={'case':'PRODUCT.TERMINAL.CLOSE.MARKED.NATIVE.001','result':'passed',
                  'survivor':survivor,'idle':idle,'busy':busy,'job':job,
                  'before':before,'review':review,'cancelled':cancelled,'closed':closed,
                  'checks':['idle_plus_busy_one_review','cancel_preserves_exact_ptys_marks_draft_layout',
                            'one_confirm_closes_exact_marked_shells_and_job','marked_pinned_survivor_kept_writable']}
        if output:output.write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps(evidence,ensure_ascii=False),flush=True)
    except Exception:
        if output:
            output.with_suffix('.failure.json').write_text(json.dumps(state(),ensure_ascii=False,indent=2)+'\n')
        raise
    finally:
        for job in jobs:
            if alive(job):os.kill(job[0],signal.SIGKILL)


def run(args):
    binary=args.binary.absolute()
    assert binary.is_file() and not binary.is_symlink() and os.access(binary,os.X_OK),'regular executable required'
    assert digest(binary)==args.sha256,'unexpected desktop SHA256'
    output=args.output.absolute();output.parent.mkdir(parents=True,exist_ok=True)
    assert not output.exists(),'evidence already exists'
    logs=output.parent/(output.stem+'.runtime');logs.mkdir(exist_ok=False)
    with tempfile.TemporaryDirectory(prefix='aether-close-marked-') as temporary, contextlib.ExitStack() as cleanup:
        owned=Path(temporary)
        env={key:os.environ[key] for key in ['PATH','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS'] if key in os.environ}
        env.update(GDK_BACKEND=args.backend,LC_ALL='C.UTF-8',LIBGL_ALWAYS_SOFTWARE='1',AETHER_AGENT_WORKSPACE='0', AETHER_STARTUP='welcome', TAURI_WEBVIEW_AUTOMATION='true')
        for key in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME','XDG_RUNTIME_DIR']:
            folder=owned/key;folder.mkdir(mode=0o700);env[key]=str(folder)
        def spawn(command,name,environment=None):
            log=cleanup.enter_context((logs/name).open('wb'))
            process=subprocess.Popen(command,cwd=owned,env=environment or env,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
            cleanup.callback(native['stop_driver'],process)
            return process
        if args.backend=='wayland':
            env.pop('DISPLAY',None);env.pop('XAUTHORITY',None)
            config=owned/'sway.conf';config.write_text('xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n')
            sway=spawn(['sway','--unsupported-gpu','-c',str(config)],'sway.log',dict(env,WLR_BACKENDS='headless',WLR_RENDERER='pixman',WLR_LIBINPUT_NO_DEVICES='1'))
            def display():
                assert sway.poll() is None,'private compositor exited'
                return next((path.name for path in Path(env['XDG_RUNTIME_DIR']).glob('wayland-*') if path.is_socket()),None)
            env['WAYLAND_DISPLAY']=wait(display,'private Wayland display unavailable')
            spawn(['wtype','-s','600000','-k','F24'],'seat.log')
        else:
            assert env.get('DISPLAY') and env.get('XAUTHORITY'),'authenticated private Xvfb required'
        with socket.socket() as slot:
            slot.bind(('127.0.0.1',0));port=slot.getsockname()[1]
        web=spawn(['WebKitWebDriver','--host=127.0.0.1',f'--port={port}'],'webdriver.log')
        driver=native['Driver'](port)
        def ready():
            assert web.poll() is None,'WebDriver exited'
            try:return driver.request('GET','/status',timeout=1).get('ready')
            except OSError:return False
        wait(ready,'WebDriver unavailable')
        cleanup.callback(driver.close)
        driver.open(binary)
        exercise(driver,owned,output)
    assert digest(binary)==args.sha256,'desktop changed during native proof'
    print('close_marked_native=passed '+args.backend+' '+args.sha256,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary',type=Path,required=True);parser.add_argument('--sha256',required=True)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--output',type=Path,required=True)
    run(parser.parse_args())
