#!/usr/bin/env python3
"""Existing real PTY -> paired headless Chrome -> real CLI, without relaunch.

All state and provider data are synthetic and private. The browser uses ordinary
controls; CDP observes actual HTTP frames and applies production frame validation.
No desktop profile, external account, or physical second device is used.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pty
import select
import signal
import socket
import struct
import subprocess
import tempfile
import termios
import time
import uuid
import fcntl

NODE_WORKER = r"""
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const commands = createInterface({input:process.stdin, terminal:false})[Symbol.asyncIterator]();
const next = async () => JSON.parse((await commands.next()).value);
const config = await next();
const emit = value => process.stdout.write(JSON.stringify(value)+'\n');
const renderer = await import(pathToFileURL(join(config.aetherRoot,'web/frames.js')));
let chrome, send, sessionId, targetId, fatal, frame, owner;
const operations = [], attaches = [];
const sequences = new Map();
function text() { return frame?.rows.map(row=>row.map(cell=>cell.text).join('')).join('\n') ?? ''; }
async function until(check,label,timeout=12000) {
  const deadline=performance.now()+timeout;
  while(performance.now()<deadline) { if(fatal) throw fatal; const value=await check(); if(value) return value; await delay(40); }
  throw Error('Timed out waiting for '+label);
}
function pipe(child) {
  const pending=new Map();let buffer='',id=0;
  child.stdio[4].setEncoding('utf8');child.stdio[4].on('data',chunk=>{
    buffer+=chunk;const parts=buffer.split('\0');buffer=parts.pop();
    for(const part of parts) {const message=JSON.parse(part);if(message.id) pending.get(message.id)?.(message);}
  });child.stdio[3].on('error',()=>{});
  return (method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const key=++id;const timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout '+method));},8000);
    pending.set(key,message=>{clearTimeout(timer);pending.delete(key);if(message.error)reject(Error('CDP rejected '+method));else resolve(message.result);});
    child.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');
  });
}
async function evaluate(expression) {const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);assert(!r.exceptionDetails,'page evaluation failed');return r.result.value;}
async function observeResponses() {
  const observed=await evaluate(`window.__btrResponses?.splice(0) ?? []`);
  for(const {path,status,value,sequence,operation,view,hasGrant} of observed) {
    assert(hasGrant,'normal UI must send the terminal grant');
    if(path.endsWith('/attach')) {
      attaches.push(status);
      if(status===200) {
        assert.equal(value.frame.session,config.epoch.replaceAll('-',''));
        owner={session:value.frame.session,epoch:value.frame.epoch};
        frame=renderer.acceptFull(null,value.frame,owner);
      }
    } else {
      assert.equal(sequence,(sequences.get(view)??0)+1,'normal UI sequence must advance once');
      sequences.set(view,sequence);
      operations.push({operation,sequence,has_grant:hasGrant});
      if(status===200&&operation==='poll'&&value.update?.frame) frame=renderer.acceptUpdate(frame,value.update.frame,owner);
    }
  }
}
async function click(selector) {
  const point=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);
  assert(point,'ordinary browser control must be visible and enabled: '+selector);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point},sessionId);
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point},sessionId);
}
async function field(selector,value) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65},sessionId);
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65},sessionId);
  await send('Input.insertText',{text:String(value)},sessionId);
}
try {
  chrome=spawn(config.chrome,['--headless=new','--remote-debugging-pipe',`--user-data-dir=${config.profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  send=pipe(chrome);
  ({targetId}=await send('Target.createTarget',{url:'about:blank'}));
  ({sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}));
  await send('Page.enable',{},sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
    const request=window.fetch.bind(window);
    window.__btrResponses=[];
    window.fetch=async (url,options)=>{
      const response=await request(url, options);
      const target=new URL(url,location.href);
      if(target.origin===location.origin&&target.pathname.startsWith('/api/terminal/')){
        const {sequence,operation,view}=JSON.parse(options.body);
        const hasGrant=new Headers(options.headers).has('X-Aether-Terminal-Grant');
        window.__btrResponses.push({path:target.pathname,status:response.status,value:await response.clone().json(),sequence,operation,view,hasGrant});
      }
      return response;
    };
  })()`,runImmediately:true},sessionId);
  await send('Emulation.setDeviceMetricsOverride',{width:1000,height:850,deviceScaleFactor:1,mobile:false},sessionId);
  await send('Page.bringToFront',{},sessionId);
  await send('Page.navigate',{url:config.origin},sessionId);
  await until(()=>evaluate(`document.visibilityState==='visible'`),'visible browser tab');
  await until(()=>evaluate(`document.querySelector('#pair-panel')?.hidden===false`),'normal pairing form');
  await field('#pair-code',config.code);await click('#pair-form button[type=submit]');
  config.code='';
  await until(()=>evaluate(`document.querySelector('#catalog-panel')?.hidden===false&&document.querySelector('#browser-terminal-panel')?.hidden===false&&!!document.querySelector('#browser-terminal-attach')&&!document.querySelector('#browser-terminal-attach').disabled`),'paired terminal control');
  assert(await evaluate(`document.querySelector('#pair-code').value===''&&!document.cookie.includes('aether_workspace')`));
  await click('#browser-terminal-attach');
  await until(async()=>{await observeResponses();return attaches.includes(409);},'active CLI lease rejection');
  emit({event:'initial-owner-rejected',status:409});
  assert.equal((await next()).command,'attach-after-crash');
  await until(()=>evaluate(`!document.querySelector('#browser-terminal-attach').disabled`),'retry control');
  await click('#browser-terminal-attach');
  await until(async()=>{await observeResponses();return attaches.includes(200)&&text().includes(config.before);},'exact pre-crash output');
  await until(()=>evaluate(`document.querySelector('#browser-terminal-input')?.disabled===false&&!document.querySelector('#browser-terminal-canvas').hidden`),'painted ACK-backed writable input');
  await evaluate(`document.querySelector('#browser-terminal-input').focus()`);
  await send('Input.insertText',{text:config.input},sessionId);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13},sessionId);
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13},sessionId);
  await until(async()=>{await observeResponses();return text().includes('REPLY:'+config.input);},'same provider reply to browser input');
  await evaluate(`document.querySelector('#browser-terminal-rows').value='30';document.querySelector('#browser-terminal-cols').value='100'`);
  assert(await evaluate(`document.querySelector('#browser-terminal-rows').value==='30'&&document.querySelector('#browser-terminal-cols').value==='100'`));
  await click('#browser-terminal-resize');
  await until(async()=>{await observeResponses();return frame?.cols===100&&frame.rows.length===30;},'real resized WireFrame');
  assert(operations.some(x=>x.operation==='ack')&&operations.some(x=>x.operation==='text')&&operations.some(x=>x.operation==='key')&&operations.some(x=>x.operation==='resize'));
  const canvas=await evaluate(`(()=>{const c=document.querySelector('#browser-terminal-canvas');return {width:c.width,height:c.height,hidden:c.hidden}})()`);assert(!canvas.hidden&&canvas.width>0&&canvas.height>0);
  await writeFile(config.screenshot,Buffer.from((await send('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'));
  emit({event:'browser-controlled',session:frame.session,frame_epoch:frame.epoch,frame_revision:frame.revision,rows:frame.rows.length,cols:frame.cols,canvas,precrash_output:true,browser_input_reply:true,resize:true,operations:operations.map(x=>({...x})),http_attach_statuses:attaches});
  assert.equal((await next()).command,'close-tab');
  await send('Target.closeTarget',{targetId});targetId=null;
  emit({event:'tab-closed'});
} catch(error) {
  let diagnostic;
  try { diagnostic=await evaluate(`({status:document.querySelector('#browser-terminal-status')?.textContent,rows:document.querySelector('#browser-terminal-rows')?.value,cols:document.querySelector('#browser-terminal-cols')?.value,visibility:document.visibilityState})`); } catch {}
  emit({event:'failure',message:error.message,diagnostic:{...diagnostic,attaches}});process.exitCode=1;
}
finally {
  if(chrome&&chrome.exitCode===null) {const exit=once(chrome,'exit');chrome.kill('SIGTERM');await Promise.race([exit,delay(1500,undefined,{ref:false})]);if(chrome.exitCode===null){chrome.kill('SIGKILL');await exit;}}
  process.stdin.destroy();
}
"""


class View:
    def __init__(self, argv, env):
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 90, 0, 0))
        self.process = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave,
                                        env=env, start_new_session=True)
        os.close(slave)
        self.data = b''

    def type(self, text):
        os.write(self.master, text)

    def expect(self, marker, seconds=10):
        until = time.monotonic() + seconds
        while marker not in self.data and time.monotonic() < until:
            if select.select([self.master], [], [], .1)[0]:
                try:
                    value = os.read(self.master, 16384)
                except OSError:
                    break
                if not value:
                    break
                self.data += value
        if marker not in self.data:
            raise RuntimeError('expected synthetic PTY output was not observed')

    def close(self, crash=False):
        if crash and self.process.poll() is None:
            self.process.kill()
        code = self.process.wait(timeout=6)
        os.close(self.master)
        return code


def wait(label, check, seconds=10):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        value = check()
        if value:
            return value
        time.sleep(.05)
    raise RuntimeError('Timed out waiting for ' + label)


def stop(process):
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sessiond', type=Path, required=True)
    parser.add_argument('--aether-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--chrome', type=Path, default=Path('/usr/bin/google-chrome'))
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    for name in ('sessiond', 'aether_root', 'chrome'):
        setattr(args, name, getattr(args, name).resolve(strict=True))
    root = args.output.resolve() if args.output else Path(tempfile.mkdtemp(prefix='browser-terminal-proof-'))
    if args.output:
        root.mkdir(mode=0o700, parents=True, exist_ok=False)
    root.chmod(0o700)
    digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    gateway_path = args.aether_root / 'scripts/serve-browser-workspace.mjs'
    report = {'passed': False, 'scope': __doc__, 'sessiond_sha256': digest(args.sessiond),
              'gateway_sha256': digest(gateway_path), 'driver_sha256': digest(Path(__file__)),
              'physical_second_device': False}
    host = gateway = browser = None
    views = []
    worker_buffer = b''
    runtime_holder = tempfile.TemporaryDirectory(prefix='btr-runtime-')
    try:
        if True:
            runtime = Path(runtime_holder.name)
            for name in ('home', 'config', 'data', 'state-base', 'run', 'host-tmp', 'bin', 'project', 'codex/sessions'):
                (runtime / name).mkdir(mode=0o700, parents=True, exist_ok=True)
            state = runtime / 'workspace'
            profile = runtime / 'codex'
            boots = root / 'provider-starts.jsonl'
            fake = runtime / 'bin/codex'
            fake.write_text("#!/usr/bin/python3\nimport json,os,sys,time\nfrom pathlib import Path\nif '--version' in sys.argv:\n print('private Codex fixture 1');raise SystemExit(0)\nwith Path(os.environ['JTERM_TEST_TRACE']).open('a') as out:out.write(json.dumps({'pid':os.getpid(),'monotonic_ns':time.monotonic_ns()})+'\\n')\nprint('READY:'+str(os.getpid()),flush=True)\nfor line in sys.stdin:print('REPLY:'+line.rstrip('\\r\\n'),flush=True)\n")
            fake.chmod(0o700)
            env = {'HOME': str(runtime/'home'), 'XDG_CONFIG_HOME': str(runtime/'config'),
                   'XDG_DATA_HOME': str(runtime/'data'), 'XDG_STATE_HOME': str(runtime/'state-base'),
                   'XDG_RUNTIME_DIR': str(runtime/'run'), 'TMPDIR': str(runtime/'host-tmp'),
                   'JTERM_WORKSPACE_STATE_DIR': str(state), 'JTERM_TEST_TRACE': str(boots),
                   'PATH': str(runtime/'bin')+':/usr/bin:/bin', 'LANG': 'C.UTF-8'}
            host_log = (root/'workspace.log').open('w')
            host = subprocess.Popen([str(args.sessiond), '--jterm-session-host'], env=env,
                                    stdin=subprocess.DEVNULL, stdout=host_log, stderr=subprocess.STDOUT)
            def live():
                value = subprocess.run([str(args.sessiond), '--jterm-live-sessions'], env=env,
                                       capture_output=True, text=True, timeout=4)
                return json.loads(value.stdout) if value.returncode == 0 else None
            wait('explicit private host', lambda: live() is not None)
            machine = subprocess.check_output([str(args.sessiond), '--jterm-workspace-host-id'], env=env, text=True).strip()
            native = str(uuid.uuid4())
            source = profile/'sessions'/f'{native}.jsonl'
            source.write_text('{}\n')
            identity = 'jterm:cli:v1:' + json.dumps(['Codex', machine, str(profile), native], separators=(',', ':'))
            descriptor = {'row': {'id': identity, 'kind': 'Cli', 'title': 'Browser PTY witness',
                'provider': 'Codex', 'cwd': str(runtime/'project'), 'preview': '', 'updated_at_ms': 0,
                'archived': False, 'pinned': False, 'tags': [], 'runtime': 'Idle'},
                'native_id': native, 'provider': 'codex', 'provider_home': str(profile),
                'source': str(source), 'cwd': str(runtime/'project'), 'cols': 90, 'rows': 24}
            initial = View([str(args.sessiond), '--jterm-session-attach', json.dumps(descriptor)], env)
            views.append(initial)
            initial.expect(b'READY:')
            before = 'before-browser-' + uuid.uuid4().hex[:8]
            initial.type(before.encode()+b'\n')
            initial.expect(('REPLY:'+before).encode())
            [entry] = wait('one attached terminal', lambda: live())
            epoch = entry['epoch']
            assert entry['state'] == 'Attached'
            gateway_err = (root/'gateway.log').open('w')
            node = subprocess.check_output(['which', 'node'], text=True).strip()
            gateway = subprocess.Popen([node, str(gateway_path), '--sessiond', str(args.sessiond),
                '--state-dir', str(state), '--terminal-epoch', epoch], env=env,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=gateway_err)
            startup = b''
            def announcement():
                nonlocal startup
                if gateway.poll() is not None:
                    raise RuntimeError('gateway exited before readiness')
                if select.select([gateway.stdout], [], [], .1)[0]:
                    startup += os.read(gateway.stdout.fileno(), 8192)
                lines = startup.decode().splitlines()
                urls = [x.removeprefix('Workspace URL: ') for x in lines if x.startswith('Workspace URL: ')]
                codes = [x.removeprefix('One-time pairing code: ') for x in lines if x.startswith('One-time pairing code: ')]
                return (urls[0], codes[0]) if urls and codes else None
            origin, code = wait('private gateway', announcement)
            startup = b''
            worker = runtime/'browser-worker.mjs'
            worker.write_text(NODE_WORKER)
            browser_err = (root/'browser-worker.log').open('w')
            browser = subprocess.Popen([node, str(worker)], env=env, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=browser_err, start_new_session=True)
            browser_input = 'after-browser-' + uuid.uuid4().hex[:8]
            def send(value):
                browser.stdin.write(json.dumps(value).encode()+b'\n'); browser.stdin.flush()
            def event(name, seconds=18):
                nonlocal worker_buffer
                def read():
                    nonlocal worker_buffer
                    if select.select([browser.stdout], [], [], .1)[0]:
                        worker_buffer += os.read(browser.stdout.fileno(), 65536)
                    while b'\n' in worker_buffer:
                        line, worker_buffer = worker_buffer.split(b'\n', 1)
                        value = json.loads(line)
                        if value.get('event') == 'failure':
                            report['browser_diagnostic'] = value.get('diagnostic')
                            raise RuntimeError(value['message'])
                        if value.get('event') == name: return value
                    if browser.poll() is not None: raise RuntimeError('browser worker exited before '+name)
                    return None
                return wait(name, read, seconds)
            send({'origin': origin, 'code': code, 'epoch': epoch, 'before': 'REPLY:'+before,
                  'input': browser_input, 'chrome': str(args.chrome), 'aetherRoot': str(args.aether_root),
                  'profile': str(runtime/'chrome'), 'screenshot': str(root/'browser-terminal.png')})
            code = ''
            event('initial-owner-rejected')
            initial.close(crash=True); views.remove(initial)
            wait('native crash lease released', lambda: (live() or [{}])[0].get('state') == 'Running')
            send({'command': 'attach-after-crash'})
            observed = event('browser-controlled')
            assert observed['session'] == epoch.replace('-', '')
            duplicate = View([str(args.sessiond), '--jterm-reattach', epoch], env); views.append(duplicate)
            duplicate.expect(b'attached to another terminal')
            assert duplicate.close() != 0; views.remove(duplicate)
            [same] = live(); assert same['epoch'] == epoch
            starts = [json.loads(line) for line in boots.read_text().splitlines()]
            assert len(starts) == 1 and Path('/proc', str(starts[0]['pid'])).exists()
            closed_at = time.monotonic()
            send({'command': 'close-tab'}); event('tab-closed')
            wait('browser close releases lease', lambda: (live() or [{}])[0].get('state') == 'Running', 10)
            released_ms = (time.monotonic()-closed_at)*1000
            resumed = View([str(args.sessiond), '--jterm-reattach', epoch], env); views.append(resumed)
            resumed.expect(('REPLY:'+browser_input).encode())
            resumed.type(b'after-browser-close\n'); resumed.expect(b'REPLY:after-browser-close')
            resumed.type(b'\x1d'); assert resumed.close() == 0; views.remove(resumed)
            [same] = live(); assert same['epoch'] == epoch
            assert len(boots.read_text().splitlines()) == 1
            browser.wait(timeout=5); assert browser.returncode == 0
            report.update(passed=True, runtime_epoch=epoch, provider_starts=1,
                provider_pid_unchanged=True, initial_cli_crashed=True, browser_initial_attach_denied=True,
                browser=observed, concurrent_cli_rejected=True, browser_tab_close_released_ms=released_ms,
                cli_reacquired_same_epoch_and_browser_output=True, actual_provider_after_close_reply=True)
            report['cleanup_stop_requested'] = True
            socket_path = state/'run/host.sock'
            if socket_path.exists():
                with socket.socket(socket.AF_UNIX) as peer:
                    peer.settimeout(2); peer.connect(str(socket_path)); peer.sendall(json.dumps({'Command':{'version':2,'command':{'Stop':{'id':identity}}}}).encode()+b'\n'); peer.recv(4096)
    except Exception as error:
        report['error'] = str(error)
        raise
    finally:
        for view in views:
            try: view.close(crash=True)
            except Exception: pass
        if browser is not None and browser.poll() is None:
            try: browser.wait(timeout=2)
            except subprocess.TimeoutExpired:
                try: os.killpg(browser.pid, signal.SIGTERM)
                except ProcessLookupError: pass
                stop(browser)
        stop(gateway); stop(host)
        time.sleep(.25)
        try: runtime_holder.cleanup()
        except OSError as error:
            report['cleanup_error'] = str(error)
            report['passed'] = False
        (root/'receipt.json').write_text(json.dumps(report, indent=2)+'\n')
        print(root)


if __name__ == '__main__':
    main()
