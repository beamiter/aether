#!/usr/bin/env python3
"""Real running native Codex fixture -> paired Chrome -> native receiver.

Synthetic local provider only. The initial owner is an isolated process using
real typed Workspace StartNative IPC, not a GUI creation acceptance claim.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid

OWNER = r'''
import json,socket,sys,time
config=json.loads(sys.stdin.readline())
with socket.socket(socket.AF_UNIX) as peer:
 peer.connect(config['socket']);peer.sendall(json.dumps({'Command':{'version':2,'command':{'StartNative':{'launch':config['launch']}}}}).encode()+b'\n')
 with peer.makefile('rb') as stream:result=json.loads(stream.readline(12*1024*1024))
print(json.dumps(result),flush=True)
while True:time.sleep(1)
'''

BROWSER = r"""
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const input=createInterface({input:process.stdin,terminal:false})[Symbol.asyncIterator]();
const next=async()=>JSON.parse((await input.next()).value);
const config=await next(), emit=value=>process.stdout.write(JSON.stringify(value)+'\n');
const {validateBrowserNative}=await import(pathToFileURL(join(config.aetherRoot,'web/browser-workspace/browser-native.js')));
let chrome,send,sessionId,targetId,task;
const statuses=[],operations=[],sequences=new Map();
function pipe(child){const pending=new Map();let buffer='',id=0;child.stdio[4].setEncoding('utf8');child.stdio[4].on('data',chunk=>{buffer+=chunk;const frames=buffer.split('\0');buffer=frames.pop();for(const text of frames){const message=JSON.parse(text);if(message.id)pending.get(message.id)?.(message);}});child.stdio[3].on('error',()=>{});return(method,params={},sessionId)=>new Promise((resolve,reject)=>{const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout '+method));},8000);pending.set(key,message=>{clearTimeout(timer);pending.delete(key);message.error?reject(Error('CDP rejected '+method)):resolve(message.result);});child.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');});}
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);assert(!r.exceptionDetails,'page evaluation failed');return r.result.value;}
async function until(check,label,timeout=14000){const end=performance.now()+timeout;while(performance.now()<end){if(await check())return;await delay(40);}throw Error('Timed out waiting for '+label);}
async function click(selector){const p=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);assert(p,'visible native-browser control required: '+selector);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p},sessionId);await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p},sessionId);}
async function observe(){for(const e of await evaluate(`window.__nativeObserved?.splice(0)??[]`)){assert(e.hasGrant,'native grant must accompany normal UI requests');if(e.path.endsWith('/attach'))statuses.push(e.status);else {assert.equal(e.sequence,(sequences.get(e.view)??0)+1);sequences.set(e.view,e.sequence);operations.push({operation:e.operation,sequence:e.sequence,status:e.status,has_grant:true});}if(e.status===200&&e.value.task){task=validateBrowserNative(e.value.task,task);assert.equal(task.runtime_epoch,config.epoch);}}}
try{
 chrome=spawn(config.chrome,['--headless=new','--remote-debugging-pipe',`--user-data-dir=${config.profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});send=pipe(chrome);
 ({targetId}=await send('Target.createTarget',{url:'about:blank'}));({sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}));await send('Page.enable',{},sessionId);
 await send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const request=window.fetch.bind(window);window.__nativeObserved=[];let previousDecline;window.__retryOldDecline=async()=>previousDecline?(await request(previousDecline.url,previousDecline.options)).status:0;window.fetch=async(url,options)=>{const response=await request(url,options);const target=new URL(url,location.href);if(target.origin===location.origin&&target.pathname.startsWith('/api/native/')){const data=JSON.parse(options.body);if(data.operation==='decline')previousDecline={url,options};window.__nativeObserved.push({path:target.pathname,status:response.status,value:await response.clone().json(),sequence:data.sequence,operation:data.operation,view:data.view,hasGrant:new Headers(options.headers).has('X-Aether-Native-Grant')});}return response;};})()`,runImmediately:true},sessionId);
 await send('Emulation.setDeviceMetricsOverride',{width:1000,height:850,deviceScaleFactor:1,mobile:false},sessionId);await send('Page.bringToFront',{},sessionId);await send('Page.navigate',{url:config.origin},sessionId);
 await until(()=>evaluate(`document.querySelector('#pair-panel')?.hidden===false&&document.visibilityState==='visible'`),'normal pairing form');await evaluate(`document.querySelector('#pair-code').focus()`);await send('Input.insertText',{text:config.code},sessionId);config.code='';await click('#pair-form button[type=submit]');
 await until(()=>evaluate(`document.querySelector('#catalog-panel')?.hidden===false&&document.querySelector('#browser-native-panel')?.hidden===false&&!document.querySelector('#browser-native-attach').disabled`),'paired native controls');await click('#browser-native-attach');await until(async()=>{await observe();return statuses.includes(409);},'original owner exclusion');emit({event:'original-owner-rejected'});
 assert.equal((await next()).command,'attach-after-crash');await until(()=>evaluate(`!document.querySelector('#browser-native-attach').disabled`),'native retry control');await click('#browser-native-attach');await until(async()=>{await observe();return task?.approvals.length===1&&task.output.includes('pending request');},'same pending approval');
 assert(await evaluate(`document.querySelector('#browser-native-follow-up').disabled===true`));emit({event:'browser-review',revision:task.revision,approval_count:task.approvals.length,runtime_epoch:task.runtime_epoch});assert.equal((await next()).command,'decline');
 await click('#browser-native-approvals button[data-approval-id]');await until(async()=>{await observe();return task?.can_prompt&&task.approvals.length===0&&task.output.includes('Decline observed');},'decline audited and current review');await until(()=>evaluate(`document.querySelector('#browser-native-follow-up').disabled===false`),'follow-up review point');
 await evaluate(`document.querySelector('#browser-native-follow-up').focus()`);await send('Input.insertText',{text:'AETHER_NATIVE_FOLLOWUP_WITNESS'},sessionId);assert(await evaluate(`document.querySelector('#browser-native-send').disabled===true&&!document.querySelector('#browser-native-consent').checked`));emit({event:'followup-awaiting-consent'});assert.equal((await next()).command,'share-followup');await click('#browser-native-consent');await click('#browser-native-send');
 await until(async()=>{await observe();return !task?.can_prompt&&task.output.includes('AETHER_NATIVE_FOLLOWUP_BUSY');},'same provider busy turn');emit({event:'followup-busy'});assert.equal((await next()).command,'release-followup');await until(async()=>{await observe();return task?.can_prompt&&task.output.includes('AETHER_NATIVE_FOLLOWUP_RESPONSE');},'second response/current review');
 const stale=await evaluate(`window.__retryOldDecline()`);assert.equal(stale,409,'old decline sequence must not replay');assert.equal(operations.filter(e=>e.operation==='decline'&&e.status===200).length,1);assert.equal(operations.filter(e=>e.operation==='follow_up'&&e.status===200).length,1);
 await writeFile(config.screenshot,Buffer.from((await send('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'));emit({event:'native-browser-complete',runtime_epoch:task.runtime_epoch,revision:task.revision,can_prompt:task.can_prompt,approval_count:task.approvals.length,old_decline_replay_status:stale,operations,attach_statuses:statuses});assert.equal((await next()).command,'close-tab');await send('Target.closeTarget',{targetId});emit({event:'tab-closed'});
}catch(error){let diagnostic;try{diagnostic=await evaluate(`({status:document.querySelector('#browser-native-status')?.textContent,visibility:document.visibilityState})`);}catch{}emit({event:'failure',message:error.message,diagnostic});process.exitCode=1;}
finally{if(chrome&&chrome.exitCode===null){const exit=once(chrome,'exit');chrome.kill('SIGTERM');await Promise.race([exit,delay(1500,undefined,{ref:false})]);if(chrome.exitCode===null){chrome.kill('SIGKILL');await exit;}}process.stdin.destroy();}
"""

def wait(label, check, seconds=15):
    end = time.monotonic()+seconds
    while time.monotonic()<end:
        value=check()
        if value:return value
        time.sleep(.05)
    raise RuntimeError('Timed out waiting for '+label)


def stop(process):
    if process is not None and process.poll() is None:
        process.terminate()
        try:process.wait(timeout=3)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=3)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--sessiond',type=Path,required=True)
    p.add_argument('--aether-root',type=Path,default=Path(__file__).resolve().parents[1])
    p.add_argument('--chrome',type=Path,default=Path('/usr/bin/google-chrome'))
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    for name in ('sessiond','aether_root','chrome'):setattr(a,name,getattr(a,name).resolve(strict=True))
    output=a.output.resolve() if a.output else Path(tempfile.mkdtemp(prefix='browser-native-proof-'))
    if a.output:output.mkdir(mode=0o700,parents=True,exist_ok=False)
    output.chmod(0o700)
    sha=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
    report={'passed':False,'scope':__doc__,'sessiond_sha256':sha(a.sessiond),'gateway_sha256':sha(a.aether_root/'scripts/serve-browser-workspace.mjs'),'driver_sha256':sha(Path(__file__)),'physical_second_device':False}
    holder=tempfile.TemporaryDirectory(prefix='bnr-runtime-');root=Path(holder.name)
    host=original=gateway=browser=None;provider_fd=None;worker_buffer=b'';task_id=None;receiver_control=None
    def command(kind,values=None):
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(8);peer.connect(str(root/'workspace/run/host.sock'));peer.sendall(json.dumps({'Command':{'version':2,'command':kind if values is None else {kind:values}}}).encode()+b'\n')
            with peer.makefile('rb') as stream:return json.loads(stream.readline(12*1024*1024))['Reply']
    try:
        for directory in ('home','config','data','runtime','tmp','bin','unused-claude'):(root/directory).mkdir(mode=0o700)
        env={'HOME':str(root/'home'),'PATH':str(root/'bin')+':/usr/bin:/bin','LANG':'C.UTF-8','XDG_CONFIG_HOME':str(root/'config'),'XDG_DATA_HOME':str(root/'data'),'XDG_STATE_HOME':str(root/'state'),'XDG_RUNTIME_DIR':str(root/'runtime'),'TMPDIR':str(root/'tmp'),'JTERM_WORKSPACE_STATE_DIR':str(root/'workspace')}
        support=runpy.run_path(str(a.aether_root/'scripts/test-two-local-webkit.py'))
        repository,baseline=support['prepare_native_task'](root,env,root/'bin')
        worktree=root/'managed/worktree';worktree.parent.mkdir(mode=0o700);branch='browser/native-fixture'
        subprocess.run(['/usr/bin/git','-C',str(repository),'worktree','add','--quiet','-b',branch,str(worktree),'HEAD'],check=True,env={'HOME':str(root/'home'),'PATH':'/usr/bin:/bin'})
        user_runtime=Path('/run/user')/str(os.getuid());bus=user_runtime/'bus'
        if not bus.is_socket():raise RuntimeError('native fixture requires the real user systemd manager bus')
        host_env=dict(env,XDG_RUNTIME_DIR=str(user_runtime),DBUS_SESSION_BUS_ADDRESS='unix:path='+str(bus))
        host_log=(output/'native-host.log').open('w');host=subprocess.Popen([str(a.sessiond),'--jterm-session-host'],env=host_env,stdin=subprocess.DEVNULL,stdout=host_log,stderr=subprocess.STDOUT)
        wait('private Workspace host',lambda:(root/'workspace/run/host.sock').is_socket())
        now=int(time.time()*1000);task_uuid=str(uuid.uuid4())
        task={'id':task_uuid,'title':'Browser native review fixture','provider':'codex','status':'created','repo_root':str(repository),'worktree_path':str(worktree),'branch':branch,'base_commit':baseline,'source':None,'source_context':None,'brief':{'goal':'Review the fixture approval','validation':None},'runtime_kind':'unassigned','terminal_session_id':None,'validation':{},'exit_code':None,'status_detail':None,'created_at_ms':now,'updated_at_ms':now}
        launch={'namespace':'fixture:browser-native','task':task,'policy':{'share_command_context':True,'redact_secrets':True},'context':{'search_path':env['PATH'],'codex_home':env['CODEX_HOME'],'claude_home':str(root/'unused-claude'),'environment':[]},'view':str(uuid.uuid4())}
        owner_log=(output/'original-view.log').open('w');original=subprocess.Popen([sys.executable,'-c',OWNER],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=owner_log,env=env,start_new_session=True)
        original.stdin.write(json.dumps({'socket':str(root/'workspace/run/host.sock'),'launch':launch}).encode()+b'\n');original.stdin.flush()
        if not select.select([original.stdout],[],[],12)[0]:raise RuntimeError('original native view did not answer')
        reply=json.loads(original.stdout.readline())['Reply']
        if 'Err' in reply:raise RuntimeError(reply['Err'])
        started=reply['Ok']['Native'];old_control=started['control'];task_id=started['snapshot']['id']
        def inspect():return command('InspectNative',{'id':task_id})['Ok']['Native']['snapshot']
        def pending_approval():
            current=inspect();view=current.get('view') or {}
            if view.get('pending_approvals') and current.get('runtime_epoch'):return current
            if not current['preparing'] and not current['live']:raise RuntimeError(str(view.get('last_error')))
        snap=wait('real pending native approval',pending_approval)
        epoch=snap['runtime_epoch'];starts_file=root/'native-provider-starts';approval_file=root/'native-approval-receipts';prompts_file=root/'native-followup-prompts'
        starts=[json.loads(line) for line in starts_file.read_text().splitlines()];assert len(starts)==1 and not approval_file.exists()
        provider_pid=starts[0]['pid'];birth=Path(f'/proc/{provider_pid}/stat').read_text().rsplit(') ',1)[1].split()[19]
        provider_fd=os.pidfd_open(provider_pid);assert '-codex-' in starts[0]['cgroup'] and '.scope' in starts[0]['cgroup']
        def provider_same():return Path(f'/proc/{provider_pid}/stat').read_text().rsplit(') ',1)[1].split()[19]==birth and len(starts_file.read_text().splitlines())==1
        node=subprocess.check_output(['which','node'],text=True).strip();gateway_log=(output/'gateway.log').open('w');gateway=subprocess.Popen([node,str(a.aether_root/'scripts/serve-browser-workspace.mjs'),'--sessiond',str(a.sessiond),'--state-dir',str(root/'workspace'),'--native-epoch',epoch],env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=gateway_log)
        startup=b''
        def announce():
            nonlocal startup
            if gateway.poll() is not None:raise RuntimeError('native gateway exited')
            if select.select([gateway.stdout],[],[],.1)[0]:startup+=os.read(gateway.stdout.fileno(),8192)
            lines=startup.decode().splitlines();urls=[v.removeprefix('Workspace URL: ') for v in lines if v.startswith('Workspace URL: ')];codes=[v.removeprefix('One-time pairing code: ') for v in lines if v.startswith('One-time pairing code: ')];return (urls[0],codes[0]) if urls and codes else None
        origin,code=wait('native browser gateway',announce);startup=b''
        worker=root/'browser-native-worker.mjs';worker.write_text(BROWSER);worker_log=(output/'browser-worker.log').open('w');browser=subprocess.Popen([node,str(worker)],env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=worker_log,start_new_session=True)
        def send(value):browser.stdin.write(json.dumps(value).encode()+b'\n');browser.stdin.flush()
        def event(name,seconds=20):
            nonlocal worker_buffer
            def read():
                nonlocal worker_buffer
                if select.select([browser.stdout],[],[],.1)[0]:worker_buffer+=os.read(browser.stdout.fileno(),65536)
                while b'\n' in worker_buffer:
                    line,worker_buffer=worker_buffer.split(b'\n',1);value=json.loads(line)
                    if value.get('event')=='failure':report['browser_diagnostic']=value.get('diagnostic');raise RuntimeError(value['message'])
                    if value.get('event')==name:return value
                if browser.poll() is not None:raise RuntimeError('browser exited before '+name)
            return wait(name,read,seconds)
        send({'origin':origin,'code':code,'epoch':epoch,'chrome':str(a.chrome),'profile':str(root/'chrome'),'aetherRoot':str(a.aether_root),'screenshot':str(output/'native-browser.png')});code=''
        event('original-owner-rejected');original.kill();original.wait(timeout=3)
        send({'command':'attach-after-crash'});pending=event('browser-review');assert pending['runtime_epoch']==epoch and provider_same()
        stale=command('ControlNative',{'control':old_control,'operation':str(uuid.uuid4()),'action':{'History':{'reset':False}}});assert 'Err' in stale,'old owner control must not remain valid'
        send({'command':'decline'});event('followup-awaiting-consent');assert not prompts_file.exists();assert [json.loads(line) for line in approval_file.read_text().splitlines()]==[{'decision':'decline'}]
        send({'command':'share-followup'});event('followup-busy');prompts=[json.loads(line) for line in prompts_file.read_text().splitlines()];assert len(prompts)==1 and prompts[0]['pid']==provider_pid and prompts[0]['thread']==starts[0]['thread'] and provider_same()
        (root/'native-followup-release').touch();send({'command':'release-followup'});done=event('native-browser-complete');assert done['runtime_epoch']==epoch and provider_same()
        close_at=time.monotonic();send({'command':'close-tab'});event('tab-closed')
        def reacquire():
            value=command('AttachRunningNative',{'id':task_id,'epoch':epoch,'view':str(uuid.uuid4())})
            return value['Ok']['Native'] if 'Ok' in value else None
        received=wait('native receiver after browser close',reacquire,10);receiver_control=received['control'];current=received['snapshot'];assert current['runtime_epoch']==epoch and current['can_prompt'] and provider_same();assert 'AETHER_NATIVE_FOLLOWUP_RESPONSE' in json.dumps(current['view']);assert len(approval_file.read_text().splitlines())==1 and len(prompts_file.read_text().splitlines())==1
        browser.wait(timeout=5);assert browser.returncode==0
        report.update(passed=True,runtime_epoch=epoch,provider_starts=1,provider_pid=provider_pid,provider_birth=birth,same_provider_pid_and_thread=True,original_view_crashed=True,original_owner_excluded_browser=True,stale_original_native_control_rejected=True,decline_audited_once=True,followup_absent_before_consent=True,followup_audited_once=True,browser=done,native_receiver_current_evidence=True,native_receiver_reacquire_ms=(time.monotonic()-close_at)*1000)
    except Exception as error:report['error']=str(error);raise
    finally:
        if browser is not None and browser.poll() is None:
            try:browser.wait(timeout=2)
            except subprocess.TimeoutExpired:
                try:os.killpg(browser.pid,signal.SIGTERM)
                except ProcessLookupError:pass
                stop(browser)
        stop(gateway);stop(original)
        if receiver_control:
            try:command('ControlNative',{'control':receiver_control,'operation':str(uuid.uuid4()),'action':'Finish'})
            except Exception:pass
        if provider_fd is not None:
            try:signal.pidfd_send_signal(provider_fd,signal.SIGTERM)
            except ProcessLookupError:pass
            os.close(provider_fd)
        stop(host);time.sleep(.25)
        try:holder.cleanup()
        except OSError as error:report['cleanup_error']=str(error);report['passed']=False
        (output/'receipt.json').write_text(json.dumps(report,indent=2)+'\n');print(output)


if __name__=='__main__':main()
