#!/usr/bin/env python3
"""Real mixed-group metadata, group navigation and one precise marked-group close review."""
import argparse
import hashlib
import json
import os
import runpy
import shlex
import signal
from pathlib import Path

HERE=Path(__file__).resolve().parent
shared=runpy.run_path(str(HERE/'test-remote-project-webkit.py'))
window_fixture=runpy.run_path(str(HERE/'test-window-close-webkit.py'))
native=shared['native'];wait=shared['wait']
COLORS={'target_local':[12,36,72,255],'target_ssh':[96,24,48,255],'survivor':[24,96,48,255]}

def digest(path):
    value=hashlib.sha256()
    with path.open('rb') as stream:
        for part in iter(lambda:stream.read(1024*1024),b''):value.update(part)
    return value.hexdigest()

def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.WORKSPACE.GROUP.ACTIONS.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities={}
    job=None
    def state():
        return driver.execute('''
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            status:document.querySelector('#status').textContent,focused:document.activeElement?.id,
            groups:Array.from(document.querySelectorAll('#workspace-group-tab-list button[data-group-id]'),button=>({id:button.dataset.groupId,
              key:button.dataset.paneKey,text:button.textContent,current:button.getAttribute('aria-current')==='true',
              pinned:button.dataset.pinned,marked:button.dataset.marked})),
            locals:Array.from(document.querySelectorAll('#local-tab-list button[data-epoch]'),button=>({epoch:button.dataset.epoch,current:button.getAttribute('aria-current')==='true'})),
            remotes:Array.from(document.querySelectorAll('#ssh-view-tab-list button[data-ssh-view]'),button=>({id:button.dataset.sshView,current:button.getAttribute('aria-current')==='true'})),
            panes:Array.from(document.querySelectorAll('#active-pane,section[id^="preview-pane-"]')).filter(pane=>!pane.hidden).map(pane=>({active:pane.id==='active-pane',label:pane.querySelector('button')?.textContent,
              pixel:Array.from(pane.querySelector('canvas').getContext('2d').getImageData(2,2,1,1).data)})),
            pin:document.querySelector('#workspace-group-pin')?.getAttribute('aria-pressed'),
            mark:document.querySelector('#workspace-group-mark')?.getAttribute('aria-pressed'),
            closeDisabled:document.querySelector('#workspace-group-close')?.disabled,
            paneCloseDisabled:document.querySelector('#close').disabled,
            review:document.querySelector('#terminal-close-review').open,
            reviewDetail:document.querySelector('#terminal-close-detail').textContent,
            reviews:Number(document.documentElement.dataset.fixtureGroupReviews||0)};
        ''')
    def current():return next((group for group in state()['groups'] if group['current']),{'id':None})
    def saved():return driver.execute("return JSON.parse(localStorage.getItem('aether.workspace-tab-groups.v2')||'null')?.layout??null;")
    def record(group):return next((item for item in (saved() or {}).get('groups',[]) if item['id']==group),{})
    def alive():assert all(native['birth'](pid)==birth for pid,birth in identities.values()),identities
    def send(name,color=None,command=None):
        wait(lambda:state()['writable'],'owned pane writer')
        receipt=owned/(name+'.pid');tty=owned/(name+'.tty')
        identity='printf "%s" "$$" > '+shlex.quote(str(receipt))+'; tty > '+shlex.quote(str(tty))
        if command is None:
            red,green,blue=color[:3]
            command=f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{red};{green};{blue}m%20s\\033[0m\\r\\n' ''; "+identity
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size>0 and tty.exists(),'kernel target receipt '+name)
        wait(lambda:state()['writable'] and not state()['draft'],'input settled '+name)
        value=native['shell_identity'](receipt);assert value[1] is not None
        assert str(Path(f'/proc/{value[0]}/fd/0').readlink())==tty.read_text().strip()
        return value
    def choose(group):
        driver.type('#workspace-group-tab-list button[data-group-id='+json.dumps(group)+']','\ue007')
        wait(lambda:current()['id']==group and state()['writable'],'primary group selected')
    def focus(label):
        if next(pane for pane in state()['panes'] if pane['active'])['label']!=label:
            selector=driver.execute("const b=Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden&&b.textContent===`Focus ${arguments[0]}`);return b?'#'+b.id:null;",[label])
            assert selector,state();driver.type(selector,'\ue007')
        wait(lambda:next(pane for pane in state()['panes'] if pane['active'])['label']==label and state()['writable'],'exact pane selected')
    def toggle(name,desired):
        if state()[name]!=str(desired).lower():driver.type('#workspace-group-'+name,'\ue007')
        wait(lambda:state()[name]==str(desired).lower(),'group '+name)
    def jump(index):
        driver.execute("document.querySelector('#ime-input').focus();")
        if args.backend=='wayland':
            import subprocess
            runtime=owned/'runtime';display=next(path.name for path in runtime.glob('wayland-*') if path.is_socket())
            subprocess.run(['wtype','-M','ctrl','-k',str(index),'-m','ctrl'],check=True,timeout=5,
                env=dict(os.environ,XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=display))
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'group-nav','actions':[
                {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':str(index)},
                {'type':'keyUp','value':str(index)},{'type':'keyUp','value':'\ue009'}]}]})
            driver.command('DELETE','/actions')
    def close_review(expected):
        driver.type('#workspace-group-close-marked','\ue007')
        wait(lambda:state()['review'],'one native-backed grouped running-work review')
        assert state()['reviews']==expected and state()['focused']=='terminal-close-cancel',state()
        assert state()['reviewDetail'].strip()
    try:
        driver.command('POST','/window/rect',{'width':1380,'height':1000})
        driver.execute("const d=document.querySelector('#terminal-close-review');new MutationObserver(()=>{if(d.open)document.documentElement.dataset.fixtureGroupReviews=String(Number(document.documentElement.dataset.fixtureGroupReviews||0)+1);}).observe(d,{attributes:true,attributeFilter:['open']});")
        driver.type('#open','\ue007');wait(lambda:state()['writable'],'first local')
        first=next(row['epoch'] for row in state()['locals'] if row['current']);identities['target_local']=send('target-local',COLORS['target_local'])
        driver.type('#new-ssh-tab','\ue007');driver.clear('#ssh-terminal-host');driver.type('#ssh-terminal-host','aether-qa');driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and any(row['current'] for row in state()['remotes']),'group SSH open')
        identities['target_ssh']=send('target-ssh',COLORS['target_ssh'])
        assert driver.execute("const s=document.querySelector('#split-pane-source');s.value=arguments[0];return s.value===arguments[0];",[first])
        driver.type('#split-tab-columns','\ue007');wait(lambda:len(state()['groups'])==1 and len(state()['panes'])==2,'mixed group formed')
        group_a=current()['id'];focus('Shell '+first)
        title='Build & logs 雪'
        driver.type('#workspace-group-rename-open','\ue007')
        driver.clear('#workspace-group-rename [name=title]');driver.type('#workspace-group-rename [name=title]',title)
        driver.type('#workspace-group-rename-save','\ue007');wait(lambda:title in current()['text'],'nonfirst pane renames whole group')
        toggle('pin',True);toggle('mark',True)
        wait(lambda:record(group_a).get('metadata')=={'title':title,'pinned':True,'marked':True},'metadata persisted on group')
        assert current()['pinned']=='true' and current()['marked']=='true'
        assert state()['closeDisabled'],'pinned group close remained available'
        if not state()['paneCloseDisabled']:
            driver.type('#close','\ue007');wait(lambda:state()['status'].startswith('Unpin'),'focused local pane pin protection')
            assert not state()['review'];alive()
        focus('aether-qa');assert current()['id']==group_a and title in current()['text'] and state()['pin']=='true' and state()['mark']=='true'
        if not state()['paneCloseDisabled']:
            driver.type('#close','\ue007');wait(lambda:state()['status'].startswith('Unpin'),'focused SSH pane pin protection')
            assert not state()['review'];alive()
        remote_draft='touch '+shlex.quote(str(owned/'remote-draft-forbidden'));driver.type('#input',remote_draft)
        focus('Shell '+first);driver.type('#new-local-tab','\ue007');wait(lambda:state()['writable'] and len(state()['groups'])==2,'independent survivor group')
        identities['survivor']=send('survivor',COLORS['survivor']);group_b=current()['id']
        assert len(set(identities.values()))==3
        toggle('pin',True);toggle('mark',True)
        survivor_draft='touch '+shlex.quote(str(owned/'survivor-draft-forbidden'));driver.type('#input',survivor_draft)
        choose(group_a);assert title in current()['text'] and current()['pinned']=='true'
        driver.type('#workspace-group-right','\ue007')
        wait(lambda:[item['id'] for item in state()['groups']]==[group_b,group_a],'whole group moved independently')
        selector='#workspace-group-tab-list button[data-group-id='+json.dumps(group_a)+']'
        point=driver.execute("const b=document.querySelector(arguments[0]);b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};",[selector])
        driver.command('POST','/actions',{'actions':[{'type':'pointer','id':'group-hover','parameters':{'pointerType':'mouse'},'actions':[{'type':'pointerMove','duration':100,'x':point['x'],'y':point['y']}]}]})
        wait(lambda:driver.execute("return document.querySelector(arguments[0]).matches(':hover');",[selector]),'actual primary group hover')
        jump(1);wait(lambda:current()['id']==group_b and state()['writable'],'Ctrl+1 is first group, not first pane')
        assert state()['draft']==survivor_draft
        driver.type('#find-terminal-tab','\ue007');driver.type('#terminal-tab-picker-query',title)
        wait(lambda:driver.execute("return document.querySelectorAll('#terminal-tab-picker-results button').length===1;"),'renamed group is one unified picker result')
        driver.type('#terminal-tab-picker-query','\ue007');wait(lambda:current()['id']==group_a and state()['writable'],'picker resolves renamed group')
        jump(1);wait(lambda:current()['id']==group_b and state()['writable'],'group navigation retains independent survivor')
        jump(2);wait(lambda:current()['id']==group_a and state()['writable'],'Ctrl+2 is second group, not second pane')
        focus('Shell '+first);toggle('pin',False)
        wait(lambda:not record(group_a).get('metadata',{}).get('pinned') and record(group_b).get('metadata',{}).get('pinned') is True,'independent pin persistence')
        job_file=owned/'group-job.pid';job_tty=owned/'group-job.tty'
        child='printf "%s" "$$" > '+shlex.quote(str(job_file))+'; tty > '+shlex.quote(str(job_tty))+'; exec sleep 600'
        driver.type('#input','sh -c '+shlex.quote(child));driver.type('#send','\ue007')
        wait(lambda:job_file.exists() and job_file.stat().st_size>0,'actual grouped foreground job')
        wait(lambda:state()['writable'] and not state()['draft'],'foreground input admitted')
        job=native['shell_identity'](job_file);assert job[1] is not None
        local_draft='touch '+shlex.quote(str(owned/'local-draft-forbidden'));driver.type('#input',local_draft)
        choose(group_b);assert state()['draft']==survivor_draft
        before=saved();alive()
        close_review(1);driver.type('#terminal-close-cancel','\ue007');wait(lambda:not state()['review'],'group Cancel')
        assert current()['id']==group_b and state()['writable'] and state()['draft']==survivor_draft
        alive();assert native['birth'](job[0])==job[1];assert saved()['groups']==before['groups']
        choose(group_a);focus('aether-qa');assert state()['draft']==remote_draft
        focus('Shell '+first);assert state()['draft']==local_draft
        choose(group_b);assert state()['draft']==survivor_draft
        close_review(2);driver.type('#terminal-close-confirm','\ue007');wait(lambda:not state()['review'],'one grouped confirmation')
        wait(lambda:all(native['birth'](identities[name][0])!=identities[name][1] for name in ['target_local','target_ssh']),'precise local and SSH group stopped')
        wait(lambda:native['birth'](job[0])!=job[1],'owned group job stopped')
        wait(lambda:len(state()['groups'])==1 and current()['id']==group_b and state()['writable'],'pinned survivor remains active and writable')
        assert state()['draft']==survivor_draft and current()['pinned']=='true' and current()['marked']=='true'
        assert native['birth'](identities['survivor'][0])==identities['survivor'][1]
        assert not any((owned/name).exists() for name in ['remote-draft-forbidden','local-draft-forbidden','survivor-draft-forbidden'])
        driver.clear('#input');assert send('survivor-after',COLORS['survivor'])==identities['survivor']
        evidence.update(identities=identities,foreground_job=job,title=title,target_group=group_a,survivor_group=group_b,
            metadata_from_nonfirst_pane=True,persisted_order=[group_b,group_a],single_review_per_attempt=True,
            cancel_preserved_pids_and_drafts=True,precise_group_confirm=True,pinned_survivor_writable=True)
        with window_fixture['window_controls'](owned,args.backend) as (named,request,respond):
            window=wait(lambda:named('Aether'),'fixture window');request(window)
            modal=wait(lambda:named('Close Aether'),'fixture survivor close confirmation');respond(modal,True)
            wait(lambda:named('Aether') is None,'fixture window closed')
        wait(lambda:native['birth'](identities['survivor'][0])!=identities['survivor'][1],'fixture survivor stopped')
        evidence['result']='passed';args.output.mkdir(parents=True,exist_ok=True)
        (args.output/'result.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n');print(json.dumps(evidence,ensure_ascii=False),flush=True)
    except Exception:
        args.output.mkdir(parents=True,exist_ok=True)
        try:evidence.update(state=state(),checkpoint=saved())
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        (args.output/'failure.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
        if job is not None and native['birth'](job[0])==job[1]:os.kill(job[0],signal.SIGKILL)
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path);parser.add_argument('--sha256',required=True)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true')
    args=parser.parse_args();args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);assert digest(args.aether)==args.sha256
    shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,
        terminal_flow=lambda driver,owned:exercise(driver,owned,args),accessibility=args.backend=='wayland')
    assert digest(args.aether)==args.sha256
