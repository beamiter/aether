#!/usr/bin/env python3
"""Actual Forge GTK author/start -> paired Chrome -> native Aether GUI.

Old GUI build provenance and the additive standalone browser runtime are recorded
separately. Only normal GTK/WebKit/Chrome controls mutate task state. The typed
Workspace observer is read-only. Provider is a private synthetic Codex app-server.
"""
import argparse
import contextlib
import hashlib
import inspect
import json
import os
from pathlib import Path
import runpy
import select
import shutil
import signal
import subprocess
import sys
import time
import traceback
from types import SimpleNamespace

from eva_fixture import prepare_aether_host


def sha(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def identity(pid):
    proc=Path('/proc')/str(pid)
    before=proc.joinpath('stat').read_text().rsplit(') ',1)[1].split()[19]
    digest=sha(proc/'exe')
    after=proc.joinpath('stat').read_text().rsplit(') ',1)[1].split()[19]
    if before!=after:raise RuntimeError('process changed during identity read')
    return {'pid':pid,'start_ticks':int(before),'exe_sha256':digest}


def start_codex_control(ui):
    # New adapters scope duplicate labels by their actually shown card. Older
    # QA14 adapters keep their existing strict unique-node behavior unchanged.
    selector = {"role": "push button"}
    if "sibling_label" in inspect.signature(ui._visible).parameters:
        selector["sibling_label"] = "Ready to start"
    control = ui._visible("Start Codex", **selector)
    ui._record("start_control_observed", control=control, selector=selector)
    return ui._click(control, label="forge_start_codex_clicked")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('candidate','artifacts','source-root','shell','wm','sessiond','browser-root','output'):p.add_argument('--'+key,type=Path,required=True)
    p.add_argument('--shell-sha256',required=True);p.add_argument('--wm-sha256',required=True)
    p.add_argument('--chrome',type=Path,default=Path('/usr/bin/google-chrome'))
    p.add_argument('--systemd-runtime',type=Path,default=Path('/run/user')/str(os.getuid()))
    a=p.parse_args()
    for key,value in vars(a).items():
        if isinstance(value,Path):setattr(a,key,value.absolute() if key=='output' else value.resolve(strict=True))
    maintained=runpy.run_path(str(Path(__file__).with_name('test-running-task-handover.py')))
    provenance=maintained['verify_inputs'](a)
    out=a.output;shutil.copyfile(__file__,out/'inputs/browser-experiment.py')
    source=a.source_root;creation=source/'jterm_core/tests/terminal-family/eva-draft/creation'
    sys.dont_write_bytecode=True;sys.path[:0]=[str(source/'jcompanion/tests'),str(creation)]
    from native_windows import NativeSession,edit_setting
    from native_eva_work_card import configure_provider
    import gtk_ui,aether_ui
    support=runpy.run_path(str(creation.parent/'native.py'))
    runner=runpy.run_path(str(creation/'run.py'))
    fixtures=runpy.run_path(str(source/'aether/scripts/test-two-local-webkit.py'))
    wait=support['wait_for'];require=maintained['require']
    browser_driver=a.browser_root/'scripts/test-browser-native-reconnect.py'
    worker_source=runpy.run_path(str(browser_driver))['BROWSER']
    require(hashlib.sha256(worker_source.encode()).hexdigest()=='40c143e00050ca5cbbfce1c4a716993d55ceda3b64da22de7636d9db56c00606','frozen Chrome worker changed')
    session=support['private_session_type'](NativeSession,edit_setting)(SimpleNamespace(host=[('forge',Path(provenance['executables']['forge']['path'])),('aether',Path(provenance['executables']['aether']['path']))],daemon=Path(provenance['executables']['jcompaniond']['path']),wm=a.wm,shell=a.shell,renderer='cairo',compositor='glx',screen='3200x1200',frame_sync=True,task_canvas=False,performance_run=True,aether_fixtures=source/'aether/scripts/test-two-local-webkit.py'))
    report={'schema':'browser-native-gui-handover/v1','passed':False,'scope':__doc__,'gui_provenance':provenance,'runtime':{'path':str(a.sessiond),'sha256':sha(a.sessiond)},'browser_sources':{'root':str(a.browser_root),'gateway_sha256':sha(a.browser_root/'scripts/serve-browser-workspace.mjs'),'driver_sha256':sha(browser_driver),'worker_sha256':hashlib.sha256(worker_source.encode()).hexdigest()},'processes':{},'events':[],'snapshots':{}}
    gateway=browser=None;worker_buffer=b''
    def event(name,**details):
        report['events'].append({'event':name,'monotonic_ns':time.monotonic_ns(),**details});(out/'progress.json').write_text(json.dumps(report,indent=2)+'\n');print(name,flush=True)
    def picture(name):session.command('import','-window','root',str(out/(name+'.png')),timeout=15)
    def records(name):
        f=session.root/name
        return [json.loads(line) for line in f.read_text().splitlines()] if f.exists() else []
    try:
        aether_ui.configure_session(session,'aether');gtk_ui.configure_session(session,'forge')
        requests=configure_provider(session)
        session.env['CODEX_HOME']=str(session.root/'native-profile');session.env['CLAUDE_CONFIG_DIR']=str(session.root/'unused-claude-profile')
        repo,base=fixtures['prepare_native_task'](session.root,session.env,session.root/'bin')
        workspace=session.root/'bin/jterm-sessiond';shutil.copyfile(a.sessiond,workspace);workspace.chmod(0o700);require(sha(workspace)==sha(a.sessiond),'runtime copy changed')
        session.start_display();gtk_ui.start_accessibility(session)
        require((a.systemd_runtime/'bus').is_socket(),'native fixture systemd bus unavailable')
        hostlog=(out/'workspace.log').open('w');session.logs.append(hostlog)
        host=subprocess.Popen(['/usr/bin/strace','-D','-f','-yy','-s','65536','-e','trace=read,write,recvfrom,sendto,getsockopt','-o',str(out/'workspace-wire.strace'),str(workspace),'--jterm-session-host'],env={**session.env,'XDG_RUNTIME_DIR':str(a.systemd_runtime),'DBUS_SESSION_BUS_ADDRESS':'unix:path='+str(a.systemd_runtime/'bus')},stdout=hostlog,stderr=hostlog,start_new_session=True);session.processes.append(host)
        endpoint=Path(session.env['JTERM_WORKSPACE_STATE_DIR'])/'run/host.sock';wait('private Workspace',endpoint.is_socket)
        observer=runner['Observer'](endpoint,host.pid,out)
        def command(name,values):return observer.call({name:values})[0]
        def catalog():return command('NativeCatalog',{'after':None,'limit':16})['NativeCatalog']['entries']
        require(catalog()==[],'fixture catalog must start empty')
        session.daemon=session.launch('daemon',[str(session.binaries['jcompaniond']),str(requests.parent)]);wait('private coordinator',(session.root/'eva.sock').is_socket)
        prepare_aether_host(session)
        session.launch_host(0,instance='forge');ui=gtk_ui.GtkCreationUI(session,'forge',instance='forge');report['forge_pid']=ui.pid;report['processes']['forge']=identity(ui.pid)
        ui._keys('ctrl+alt+shift+t');time.sleep(.5);ui._click(ui._visible('New task',role='push button'),label='new_project_task_clicked')
        def fill(name,text):
            ui._click(ui._visible(name,kind='editable'),label=name.replace(' ','_'));ui._keys('ctrl+a');ui._type(text);require(ui._visible(name,kind='editable')['text']==text,'actual Forge field changed: '+name)
        fill('Task title','Forge browser migration witness');fill('Repository directory',str(repo));fill('Task goal','Review the fixture approval. Preserve this task through browser control and native return.')
        picture('01-forge-authored');ui._click(ui._visible('Create task',kind='button'),label='ordinary_task_create_clicked');time.sleep(2);start_codex_control(ui)
        entries=wait('one native task',lambda:catalog() or None);require(len(entries)==1,'duplicate fixture task');task=entries[0]['id']
        def snapshot():return command('InspectNative',{'id':task})['Native']['snapshot']
        before=wait('real pending native review',lambda:(s if (s.get('view') or {}).get('pending_approvals') else None) if (s:=snapshot()) else None)
        starts=records('native-provider-starts');require(len(starts)==1 and not records('native-approval-receipts'),'provider launch/review precondition changed');provider=starts[0];provider_identity=identity(provider['pid']);epoch=before['runtime_epoch'];approval=before['view']['pending_approvals'][0]['id']
        report.update(task_id=task,task_uuid=before['task']['id'],incarnation=before['incarnation'],runtime_epoch=epoch,approval_id=approval,provider=provider)
        report['snapshots']['forge_pending']=before;picture('02-forge-pending');event('forge_pending',snapshot=before)
        node=shutil.which('node');gateway_log=(out/'gateway.log').open('w');session.logs.append(gateway_log)
        gateway=subprocess.Popen([node,str(a.browser_root/'scripts/serve-browser-workspace.mjs'),'--sessiond',str(workspace),'--state-dir',session.env['JTERM_WORKSPACE_STATE_DIR'],'--native-epoch',epoch],env=session.env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=gateway_log,start_new_session=True);report['gateway_pid']=gateway.pid;report['processes']['gateway']=identity(gateway.pid)
        startup=b''
        def ready():
            nonlocal startup
            if gateway.poll() is not None:raise RuntimeError('gateway exited')
            if select.select([gateway.stdout],[],[],.1)[0]:startup+=os.read(gateway.stdout.fileno(),8192)
            lines=startup.decode().splitlines();urls=[v.removeprefix('Workspace URL: ') for v in lines if v.startswith('Workspace URL: ')];codes=[v.removeprefix('One-time pairing code: ') for v in lines if v.startswith('One-time pairing code: ')];return (urls[0],codes[0]) if urls and codes else None
        origin,code=wait('browser gateway ready',ready);startup=b'';worker=session.root/'browser-native.mjs';worker.write_text(worker_source);browser_log=(out/'browser-worker.log').open('w');session.logs.append(browser_log)
        browser=subprocess.Popen([node,str(worker)],env=session.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=browser_log,start_new_session=True)
        def send(data):browser.stdin.write(json.dumps(data).encode()+b'\n');browser.stdin.flush()
        def receive(name):
            nonlocal worker_buffer
            def read():
                nonlocal worker_buffer
                if select.select([browser.stdout],[],[],.1)[0]:worker_buffer+=os.read(browser.stdout.fileno(),65536)
                while b'\n' in worker_buffer:
                    line,worker_buffer=worker_buffer.split(b'\n',1);value=json.loads(line)
                    if value.get('event')=='failure':report['browser_diagnostic']=value.get('diagnostic');raise RuntimeError(value['message'])
                    if value.get('event')==name:return value
                if browser.poll() is not None:raise RuntimeError('Chrome worker exited before '+name)
            return wait(name,read)
        send({'origin':origin,'code':code,'epoch':epoch,'chrome':str(a.chrome),'profile':str(session.root/'chrome-profile'),'aetherRoot':str(a.browser_root),'screenshot':str(out/'03-browser-response.png')});code='';receive('original-owner-rejected');event('browser_live_owner_refused')
        report['forge_crash']=support['kill_gui'](session,'forge',support['process_identity'](session,'forge','forge'));event('forge_crashed',crash=report['forge_crash']);send({'command':'attach-after-crash'});review=receive('browser-review');require(review['runtime_epoch']==epoch and identity(provider['pid'])==provider_identity,'provider/epoch changed on browser transfer')
        def relay():
            children=set()
            for f in (Path('/proc')/str(gateway.pid)/'task').glob('*/children'):
                with contextlib.suppress(OSError):children.update(map(int,f.read_text().split()))
            matches=[]
            for pid in children:
                with contextlib.suppress(OSError):
                    item=identity(pid)
                    if item['exe_sha256']==sha(a.sessiond):matches.append(item)
            require(len(matches)<=1,'multiple native relay children');return matches[0] if matches else None
        report['processes']['relay']=wait('live native relay identity',relay);report['relay_pid']=report['processes']['relay']['pid'];report['snapshots']['browser_review']=snapshot();event('browser_review',browser=review,snapshot=report['snapshots']['browser_review'])
        send({'command':'decline'});receive('followup-awaiting-consent');require(records('native-approval-receipts')==[{'decision':'decline'}] and not records('native-followup-prompts'),'decline/consent boundary changed');send({'command':'share-followup'});receive('followup-busy');prompts=records('native-followup-prompts');require(len(prompts)==1 and prompts[0]['pid']==provider['pid'] and prompts[0]['thread']==provider['thread'] and identity(provider['pid'])==provider_identity,'follow-up changed native process/thread')
        (session.root/'native-followup-release').touch();send({'command':'release-followup'});complete=receive('native-browser-complete');report['browser']=complete;report['snapshots']['browser_complete']=snapshot();require(identity(report['relay_pid'])==report['processes']['relay'],'browser relay process changed during mutation');event('browser_complete',browser=complete,snapshot=report['snapshots']['browser_complete'])
        send({'command':'close-tab'});receive('tab-closed');browser.wait(timeout=5);require(browser.returncode==0,'Chrome worker failed');event('browser_closed')
        session.env['GTK_A11Y']='none';session.launch_host(1,instance='aether');d=session.aether_driver;report['receiver_pid']=session.window_pids['aether'];report['processes']['receiver']=identity(report['receiver_pid'])
        def click(selector):d.execute("document.querySelector(arguments[0]).scrollIntoView({block:'center',inline:'nearest'})",[selector]);d.click(selector)
        def enabled(selector):return d.execute('return !document.querySelector(arguments[0]).disabled',[selector])
        for selector in ('#agent-workspace','#workspace-native'):
            if not d.execute('return document.querySelector(arguments[0]).open',[selector]):click(selector+' > summary')
        click('#native-refresh');wait('receiver task catalog',lambda:task in d.execute("return Array.from(document.querySelector('#native-select').options,x=>x.value)"));d.type('#native-select',task);wait('receiver open action',lambda:enabled('#native-open'));click('#native-open');wait('receiver actual current control',lambda:enabled('#native-stop'))
        wait('receiver visible exact browser response',lambda:'AETHER_NATIVE_FOLLOWUP_RESPONSE' in d.execute("return document.querySelector('#native-output').textContent"))
        current=snapshot();require(current['id']==before['id'] and current['incarnation']==before['incarnation'] and current['runtime_epoch']==epoch and current['task']['worktree_path']==before['task']['worktree_path'] and current['view']['provider_thread_id']==before['view']['provider_thread_id'] and identity(provider['pid'])==provider_identity,'native receiver identity changed')
        require(len(records('native-provider-starts'))==1 and len(records('native-followup-prompts'))==1 and records('native-approval-receipts')==[{'decision':'decline'}],'native receiver replayed provider action')
        report['snapshots']['receiver']=current;report.update(passed=True,provider_starts=records('native-provider-starts'),followups=records('native-followup-prompts'),approval_receipts=records('native-approval-receipts'),receiver_visible_response=True,same_task_epoch_worktree_provider_thread=True)
        picture('04-aether-current-response');event('native_receiver_current',snapshot=current);click('#native-finish');wait('fixture provider finish',lambda:not snapshot()['ownership_locked']);event('fixture_finished')
    except BaseException as error:
        report['passed']=False;report['error']=type(error).__name__+': '+str(error);(out/'traceback.log').write_text(traceback.format_exc())
        with contextlib.suppress(Exception):picture('failed')
    finally:
        for process in (browser,gateway):
            if process is not None and process.poll() is None:
                process.terminate()
                with contextlib.suppress(subprocess.TimeoutExpired):process.wait(timeout=3)
                if process.poll() is None:process.kill();process.wait(timeout=3)
        fixture=os.fsencode(session.root/'bin/native-codex-fixture.py')
        for item in records('native-provider-starts'):
            with contextlib.suppress(OSError):
                fd=os.pidfd_open(item['pid'])
                try:
                    if fixture in Path('/proc',str(item['pid']),'cmdline').read_bytes().split(b'\0'):signal.pidfd_send_signal(fd,signal.SIGTERM)
                finally:os.close(fd)
        with contextlib.suppress(Exception):session.close()
        for name in ('native-provider-starts','native-approval-receipts','native-followup-prompts'):
            f=session.root/name
            if f.exists():shutil.copyfile(f,out/name)
        (out/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(out,flush=True)
    return int(not report['passed'])


if __name__=='__main__':raise SystemExit(main())
