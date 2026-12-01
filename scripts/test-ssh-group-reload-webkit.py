#!/usr/bin/env python3
"""Real grouped SSH prepare/claim through IME link-loss recovery and one missing actor."""
import argparse
import hashlib
import json
import runpy
import shlex
import tempfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
shared=runpy.run_path(str(HERE/'test-remote-project-webkit.py'))
window_fixture=runpy.run_path(str(HERE/'test-window-close-webkit.py'))
native=shared['native']
wait=shared['wait']
TRACE='aether.fixture.group-reload.trace'
COLORS={'local1':[12,36,72,255],'ssh1':[96,24,48,255],'local2':[24,96,48,255],'ssh2':[64,48,96,255]}

def digest(path):
    value=hashlib.sha256()
    with path.open('rb') as stream:
        for part in iter(lambda:stream.read(1024*1024),b''):value.update(part)
    return value.hexdigest()

def trace_install(driver):
    return driver.execute('''
      if(document.documentElement.dataset.fixtureReloadTrace==='yes')return true;
      if(!window.fetch||!window.__TAURI_INTERNALS__)return false;
      const original=window.fetch.bind(window),key=arguments[0];
      const read=()=>JSON.parse(sessionStorage.getItem(key)||'{"owners":{},"events":[]}');
      const status=document.querySelector('#status');
      if(status)new MutationObserver(()=>{
        const trace=read();trace.statuses=[...(trace.statuses??[]).slice(-9),status.textContent.slice(0,600)];
        sessionStorage.setItem(key,JSON.stringify(trace));
      }).observe(status,{subtree:true,childList:true,characterData:true});
      function observe(action,value,failed){
        const operation=action.operation,trace=read(),body=value?.response??value;
        if(failed)trace.events.push({operation,error:String(value).slice(0,600)});
        const owner=body?.owner??(body?.session&&body?.generation?body:null);
        const viewId=value?.view_id??action?.view_id;
        if(owner&&viewId)trace.owners[viewId]={view_id:viewId,owner};
        if(operation==='prepare_reload'){
          trace.prepared=action.view;trace.ticketShape=typeof value?.ticket==='string'&&/^[a-f0-9]{32}$/.test(value.ticket);
          trace.events.push({operation,version:action.view?.version});
        }
        if(operation==='claim_reload'){
          trace.claimed=true;
          for(const retained of value?.retained_views??[])if(retained.owner&&retained.view_id)
            trace.owners[retained.view_id]={view_id:retained.view_id,owner:retained.owner};
        }
        if(trace.events.length>20)trace.events=trace.events.slice(-20);
        sessionStorage.setItem(key,JSON.stringify(trace));
      }
      window.fetch=function(url,options){
        let action=null;
        if(String(url).endsWith('/ssh_terminal')){
          try{action=JSON.parse(options?.body).action;}catch{/* Other transport bodies are not observed. */}
        }
        const operation=action?.operation;
        const watched=action&&(['open_view','restore_view','prepare_reload','claim_reload'].includes(operation)
          ||operation==='view'&&['reactivate','attach'].includes(action.action?.operation));
        const result=original(url,options);
        if(!watched)return result;
        return result.then(response=>response.clone().text().then(text=>{
          let value;try{value=JSON.parse(text);}catch{value=text;}
          observe(action,value,response.headers.get('Tauri-Response')!=='ok');return response;
        },()=>response));
      };
      document.documentElement.dataset.fixtureReloadTrace='yes';return true;
    ''',[TRACE])

def rpc(driver,action):
    return driver.command('POST','/execute/async',{'script':
        "const done=arguments[arguments.length-1];window.__TAURI__.core.invoke('ssh_terminal',{action:arguments[0]}).then(value=>done({ok:value}),error=>done({error:String(error)}));",
        'args':[action]})

def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.SSH.GROUP.RELOAD.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities={};ids={};drafts={}
    def state():
        return driver.execute('''
          const geometry=['--pane-x','--pane-y','--pane-width','--pane-height'];
          return {time:performance.timeOrigin,writable:!document.querySelector('#input').disabled,
            draft:document.querySelector('#input').value,focused:document.activeElement?.id,status:document.querySelector('#status').textContent,
            preedit:!document.querySelector('#terminal-preedit').hidden,
            groups:Array.from(document.querySelectorAll('#workspace-group-tab-list button[data-group-id]'),button=>({id:button.dataset.groupId,
              current:button.getAttribute('aria-current')==='true',key:button.dataset.paneKey,text:button.textContent})),
            locals:Array.from(document.querySelectorAll('#local-tab-list button[data-epoch]'),button=>({epoch:button.dataset.epoch,current:button.getAttribute('aria-current')==='true'})),
            remotes:Array.from(document.querySelectorAll('#ssh-view-tab-list button[data-ssh-view]'),button=>({id:button.dataset.sshView,
              current:button.getAttribute('aria-current')==='true',text:button.textContent})),
            panes:Array.from(document.querySelectorAll('#active-pane,section[id^="preview-pane-"]')).filter(pane=>!pane.hidden).map(pane=>({active:pane.id==='active-pane',
              label:pane.querySelector('button')?.textContent,geometry:geometry.map(name=>pane.style.getPropertyValue(name)),
              pixel:Array.from(pane.querySelector('canvas').getContext('2d').getImageData(2,2,1,1).data)})),
            trace:JSON.parse(sessionStorage.getItem(arguments[0])||'null'),ticket:sessionStorage.getItem('aether.ssh-writer-reload')};
        ''',[TRACE])
    def current():return next((group for group in state()['groups'] if group['current']),{'id':None})
    def saved():return driver.execute("return JSON.parse(localStorage.getItem('aether.workspace-tab-groups.v2')||'null')?.layout??null;")
    def alive(names):assert all(native['birth'](identities[name][0])==identities[name][1] for name in names)
    def send(name,color):
        wait(lambda:state()['writable'],'exact writer ready '+name)
        receipt=owned/(name+'.pid');tty=owned/(name+'.tty');red,green,blue=color[:3]
        command=(f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{red};{green};{blue}m%20s\\033[0m\\r\\n' ''; "
                 +'printf "%s" "$$" > '+shlex.quote(str(receipt))+'; tty > '+shlex.quote(str(tty)))
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size and tty.exists(),'kernel identity '+name)
        wait(lambda:state()['writable'] and not state()['draft'],'settled command '+name)
        identity=native['shell_identity'](receipt);assert identity[1] is not None
        assert str(Path(f'/proc/{identity[0]}/fd/0').readlink())==tty.read_text().strip()
        return identity
    def focus(label,writable=True):
        active=next(pane for pane in state()['panes'] if pane['active'])
        if active['label']!=label:
            selector=driver.execute("const b=Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden&&b.textContent===`Focus ${arguments[0]}`);return b?'#'+b.id:null;",[label])
            assert selector,state();driver.type(selector,'\ue007')
        wait(lambda:next(pane for pane in state()['panes'] if pane['active'])['label']==label,'focused '+label)
        if writable:wait(lambda:state()['writable'],'focused writer '+label)
    def choose(group):
        driver.type('#workspace-group-tab-list button[data-group-id='+json.dumps(group)+']','\ue007')
        wait(lambda:current()['id']==group and len(state()['panes'])==2,'group selected')
    def local(name):
        driver.type('#open' if not state()['locals'] else '#new-local-tab','\ue007')
        wait(lambda:state()['writable'] and any(row['current'] for row in state()['locals']),'local open')
        epoch=next(row['epoch'] for row in state()['locals'] if row['current'])
        identities[name]=send(name,COLORS[name]);return epoch
    def remote(name,alias):
        driver.type('#new-ssh-tab','\ue007');driver.clear('#ssh-terminal-host');driver.type('#ssh-terminal-host',alias);driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and any(row['current'] for row in state()['remotes']),'SSH open')
        view=next(row['id'] for row in state()['remotes'] if row['current']);ids[name]=view
        identities[name]=send(name,COLORS[name]);return view
    def split(epoch,axis):
        assert driver.execute("const s=document.querySelector('#split-pane-source');s.value=arguments[0];return s.value===arguments[0];",[epoch])
        driver.type('#split-tab-'+axis,'\ue007');wait(lambda:len(state()['panes'])==2,'mixed split')
    def resize(label):
        driver.type('#command-palette-open','\ue007');driver.clear('#command-palette-query');driver.type('#command-palette-query',label)
        wait(lambda:driver.execute("return Array.from(document.querySelectorAll('#command-palette-results button')).some(b=>b.getAttribute('aria-disabled')!=='true');"),'resize enabled')
        driver.type('#command-palette-query','\ue007');wait(lambda:not driver.execute("return document.querySelector('#command-palette').open;"),'resize completed')
    def owners():return (state()['trace'] or {}).get('owners',{})
    def call(action):
        result=rpc(driver,action)
        assert 'ok' in result,result
        return result['ok']
    def negative_parked(view,owner,name):
        marker=owned/(name+'.forbidden')
        command='printf GROUP_PARKED_WRITE_FORBIDDEN > '+shlex.quote(str(marker))+'\n'
        result=rpc(driver,{'operation':'view','view_id':view,'action':{'operation':'request','command':{'kind':'write','owner':owner,'bytes':list(command.encode())}}})
        message=result.get('error') or result.get('ok',{}).get('error','')
        assert 'suspended' in message.lower(),result
        assert not marker.exists();return message
    def reload(phase):
        before=state();reference=owners()[ids['ssh1']]
        assert driver.execute("const f=document.querySelector('#ime-input');f.focus();f.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));f.dispatchEvent(new CompositionEvent('compositionupdate',{bubbles:true,data:'未'}));return !document.querySelector('#terminal-preedit').hidden;")
        args.marker.write_text(json.dumps({'session':reference['owner']['session'],'phase':phase}))
        wait(lambda:state()['status'].startswith('SSH terminal paused:') and not state()['writable'],'real SSH poll failure')
        assert args.consumed.exists() and json.loads(args.consumed.read_text())['phase']==phase
        driver.type('#recover','\ue007')
        def replaced():
            try:
                current_state=state()
                if current_state['time']==before['time']:return False
                trace_install(driver)
                return current_state['trace'] and current_state['trace'].get('prepared',{}).get('version')==2
            except (OSError,RuntimeError) as error:
                evidence['navigation_poll_error']=str(error)
                return False
        wait(replaced,'native prepare v2 and actual document replacement')
        wait(lambda:'recovered' in state()['status'].lower() and len(state()['groups'])==2,'native claim restores grouped view')
        assert state()['ticket'] is None and state()['trace']['ticketShape']
        wait(lambda:state()['focused']=='ime-input','recovered terminal IME focus')
        trace_install(driver)
        return before,state()
    try:
        driver.command('POST','/window/rect',{'width':1380,'height':1000});assert trace_install(driver)
        first=local('local1');remote('ssh1','aether-qa');split(first,'columns')
        resize('Resize pane right');resize('Resize pane right');resize('Resize pane right');group_a=current()['id']
        drafts['ssh1']='touch '+shlex.quote(str(owned/'remote-a-draft-forbidden'));driver.type('#input',drafts['ssh1'])
        focus('Shell '+first);drafts['local1']='touch '+shlex.quote(str(owned/'local-a-draft-forbidden'));driver.type('#input',drafts['local1'])
        second=local('local2');remote('ssh2','aether-qa-two');split(second,'rows')
        resize('Resize pane down');resize('Resize pane down');group_b=current()['id']
        driver.type('#workspace-group-rename-open','\ue007')
        driver.type('#workspace-group-rename input[name="title"]','Hot reload logs')
        driver.type('#workspace-group-rename-save','\ue007')
        driver.type('#workspace-group-mark','\ue007')
        drafts['ssh2']='touch '+shlex.quote(str(owned/'remote-b-draft-forbidden'));driver.type('#input',drafts['ssh2'])
        focus('Shell '+second);drafts['local2']='touch '+shlex.quote(str(owned/'local-b-draft-forbidden'));driver.type('#input',drafts['local2'])
        focus('aether-qa-two');choose(group_a);focus('aether-qa')
        wait(lambda:len(owners())==2,'normal open/reactivate owner trace')
        baseline=saved();assert len(baseline['groups'])==2 and len(state()['remotes'])==2
        assert next(group['metadata'] for group in baseline['groups'] if group['id']==group_b)=={'title':'Hot reload logs','marked':True}
        assert len(set(identities.values()))==4
        assert sorted(group['tree']['share'] for group in baseline['groups'])==[600,650]
        parked=owners()[ids['ssh2']];initial_opens=sum(event['kind']=='open' for event in events(args));assert initial_opens==2
        before,claimed=reload('baseline');alive(identities)
        evidence.update(document_before=before['time'],document_after=claimed['time'],restored_focus=claimed['focused'])
        assert state()['draft']==drafts['ssh1'] and state()['writable']
        assert len(state()['remotes'])==2 and len([view for view in saved()['views'] if view['kind']=='local'])==2
        wait(lambda:sorted(pane['pixel'] for pane in state()['panes'])==sorted([COLORS['local1'],COLORS['ssh1']]),'retained local/SSH group pixels after claim')
        assert saved()['groups']==baseline['groups']
        assert any(group['id']==group_b and 'Hot reload logs' in group['text'] for group in state()['groups'])
        denied=negative_parked(ids['ssh2'],owners().get(ids['ssh2'],parked)['owner'],'parked-after-claim')
        assert sum(event['kind']=='open' for event in events(args))==initial_opens
        driver.clear('#input');assert send('ssh1-after',COLORS['ssh1'])==identities['ssh1'];driver.type('#input',drafts['ssh1'])
        focus('Shell '+first);assert state()['draft']==drafts['local1'];driver.clear('#input')
        assert send('local1-after',COLORS['local1'])==identities['local1'];driver.type('#input',drafts['local1'])
        focus('aether-qa');choose(group_b);focus('aether-qa-two')
        assert state()['draft']==drafts['ssh2'] and state()['writable'];driver.clear('#input')
        assert send('ssh2-after',COLORS['ssh2'])==identities['ssh2'];driver.type('#input',drafts['ssh2'])
        focus('Shell '+second);assert state()['draft']==drafts['local2'];driver.clear('#input')
        assert send('local2-after',COLORS['local2'])==identities['local2'];driver.type('#input',drafts['local2'])
        focus('aether-qa-two');choose(group_a);focus('aether-qa')
        assert saved()['groups']==baseline['groups'];alive(identities)
        evidence.update(identities=identities,groups=baseline['groups'],parked_denial=denied,baseline_reloaded=True,
            original_opens=initial_opens,no_automatic_spawn=True,explicit_group_resume=True)
        if not args.no_missing_actor:
            missing=owners()[ids['ssh2']]
            closed=call({'operation':'close_view','view_id':ids['ssh2'],'owner':missing['owner'],'confirmed':True})
            assert closed.get('response',closed).get('closed') is True,closed
            wait(lambda:native['birth'](identities['ssh2'][0])!=identities['ssh2'][1],'owned parked actor closed')
            assert len(state()['remotes'])==2,'UI must still contain stale metadata for prune test'
            reload('missing-actor');alive(['local1','local2','ssh1'])
            assert len(state()['remotes'])==1 and len([view for view in saved()['views'] if view['kind']=='local'])==2 and len(state()['groups'])==2
            assert current()['id']==group_a and state()['writable'] and state()['draft']==drafts['ssh1']
            # Partial recovery protects the complete durable checkpoint. The
            # live group, not that checkpoint, must drop the missing actor.
            assert saved()['groups']==baseline['groups']
            driver.type('#workspace-group-tab-list button[data-group-id='+json.dumps(group_b)+']','\ue007')
            wait(lambda:current()['id']==group_b and len(state()['panes'])==1,'missing actor pruned from live group')
            focus('Shell '+second);assert state()['draft']==drafts['local2']
            driver.clear('#input');assert send('local2-after-missing',COLORS['local2'])==identities['local2'];driver.type('#input',drafts['local2'])
            choose(group_a);focus('aether-qa');assert state()['draft']==drafts['ssh1'] and state()['writable']
            assert saved()['groups']==baseline['groups']
            assert sum(event['kind']=='open' for event in events(args))==initial_opens
            assert all(not (owned/name).exists() for name in ['remote-a-draft-forbidden','remote-b-draft-forbidden','local-a-draft-forbidden','local-b-draft-forbidden'])
            evidence['missing_parked_actor_pruned_without_spawn']=True
        # Close each retained fixture SSH actor through its normal precise UI.
        for row in list(state()['remotes']):
            driver.type('#ssh-view-tab-list button[data-ssh-view='+json.dumps(row['id'])+']','\ue007')
            wait(lambda row=row: any(item['current'] and item['id']==row['id'] for item in state()['remotes']),'fixture SSH select')
            driver.close_terminal()
            name=next(name for name,view in ids.items() if view==row['id'])
            wait(lambda name=name:native['birth'](identities[name][0])!=identities[name][1],'fixture remote stopped')
            wait(lambda:not driver.execute("return document.querySelector('#close').disabled;"),'fixture close receipt settled')
        with window_fixture['window_controls'](owned,args.backend) as (named,request,respond):
            window=wait(lambda:named('Aether'),'fixture native window');request(window)
            modal=wait(lambda:named('Close Aether'),'fixture local close confirmation');respond(modal,True)
            wait(lambda:named('Aether') is None,'fixture window closed')
        wait(lambda:all(native['birth'](identities[name][0])!=identities[name][1] for name in ['local1','local2']),'fixture locals stopped')
        evidence['result']='passed';args.output.mkdir(parents=True,exist_ok=True)
        (args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)
    except Exception:
        args.output.mkdir(parents=True,exist_ok=True)
        try:evidence.update(state=state(),checkpoint=saved(),events=events(args))
        except (OSError,RuntimeError,ValueError) as diagnostic:evidence['diagnostic_error']=str(diagnostic)
        (args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n');raise

def events(args):
    return [json.loads(line) for line in args.log.read_text().splitlines()] if args.log.exists() else []

def fault_helper(directory,helper):
    path=directory/'helper';marker=directory/'fault.json';consumed=directory/'consumed.json';log=directory/'events.jsonl'
    code='''#!/usr/bin/python3
import fcntl,json,os,subprocess,sys
from pathlib import Path
REAL=__REAL__;MARKER=Path(__MARKER__);CONSUMED=Path(__CONSUMED__);LOG=__LOG__
def note(event):
 fd=os.open(LOG,os.O_WRONLY|os.O_APPEND|os.O_CREAT,0o600)
 try:
  fcntl.flock(fd,fcntl.LOCK_EX);os.write(fd,(json.dumps(event)+'\\n').encode())
 finally:os.close(fd)
if len(sys.argv)<2 or sys.argv[1]!='stdio':os.execv(REAL,[REAL,*sys.argv[1:]])
child=subprocess.Popen([REAL,*sys.argv[1:]],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
try:
 while True:
  line=sys.stdin.buffer.readline(32*1024*1024+1)
  if not line:break
  request=json.loads(line);command=request.get('command',{});kind=command.get('kind')
  if kind=='open':note({'kind':'open'})
  if MARKER.exists() and kind in ['poll','poll_with_status','poll_packed']:
   fault=json.loads(MARKER.read_text())
   if command.get('owner',{}).get('session')==fault.get('session'):
    MARKER.unlink();CONSUMED.write_text(json.dumps(fault));note({'kind':'fault','phase':fault['phase'],'session':fault['session']})
    sys.stdout.buffer.write(b'fixture malformed poll reply\\n');sys.stdout.buffer.flush();break
  child.stdin.write(line);child.stdin.flush()
  reply=child.stdout.readline(32*1024*1024+1)
  if not reply:break
  sys.stdout.buffer.write(reply);sys.stdout.buffer.flush()
finally:
 child.stdin.close();child.stdout.close()
 try:child.wait(timeout=2)
 except subprocess.TimeoutExpired:child.kill();child.wait()
'''
    for key,value in {'__REAL__':str(helper),'__MARKER__':str(marker),'__CONSUMED__':str(consumed),'__LOG__':str(log)}.items():code=code.replace(key,repr(value))
    path.write_text(code);path.chmod(0o700);return path,marker,consumed,log

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path);parser.add_argument('--sha256',required=True)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');parser.add_argument('--no-missing-actor',action='store_true')
    args=parser.parse_args();args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);assert digest(args.aether)==args.sha256
    with tempfile.TemporaryDirectory(prefix='aether-group-reload-fault-') as temporary:
        proxy,args.marker,args.consumed,args.log=fault_helper(Path(temporary),args.helper)
        shared['exercise'](args.aether,proxy,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,
            terminal_flow=lambda driver,owned:exercise(driver,owned,args),accessibility=args.backend=='wayland')
    assert digest(args.aether)==args.sha256
