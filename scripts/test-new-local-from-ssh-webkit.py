#!/usr/bin/env python3
"""User-visible New Local from standalone and mixed SSH: exact PTYs, cwd and drafts."""
import argparse
import json
import os
import pwd
import runpy
import shlex
from pathlib import Path

HERE=Path(__file__).resolve().parent
BASE=runpy.run_path(str(HERE/'test-workspace-group-actions-webkit.py'))
RELOAD=runpy.run_path(str(HERE/'test-ssh-group-reload-webkit.py'))
shared=BASE['shared'];native=BASE['native'];wait=BASE['wait']


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.NEW.LOCAL.FROM.SSH.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities={};directories={}
    def state():
        return driver.execute('''return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
        status:document.querySelector('#status').textContent,focused:document.activeElement?.id,
        groups:Array.from(document.querySelectorAll('#workspace-group-tab-list [data-group-id]'),b=>({id:b.dataset.groupId,current:b.getAttribute('aria-current')==='true',key:b.dataset.paneKey})),
        locals:Array.from(document.querySelectorAll('#local-tab-list [data-epoch]'),b=>({epoch:b.dataset.epoch,current:b.getAttribute('aria-current')==='true'})),
        remotes:Array.from(document.querySelectorAll('#ssh-view-tab-list [data-ssh-view]'),b=>({id:b.dataset.sshView,current:b.getAttribute('aria-current')==='true'})),
        panes:Array.from(document.querySelectorAll('#active-pane,section[id^="preview-pane-"]')).filter(p=>!p.hidden).length};''')
    def saved():return driver.execute("return JSON.parse(localStorage.getItem('aether.workspace-tab-groups.v2')).layout")
    def group():return next(g['id'] for g in state()['groups'] if g['current'])
    def owner(view):
        return driver.execute("return JSON.parse(sessionStorage.getItem(arguments[0])||'{}').owners?.[arguments[1]]?.owner",[RELOAD['TRACE'],view])
    def send(name,extra=''):
        pid=owned/(name+'.pid');tty=owned/(name+'.tty');cwd=owned/(name+'.cwd')
        command=extra+'printf "%s" "$$" > '+shlex.quote(str(pid))+'; tty > '+shlex.quote(str(tty))+'; pwd -P > '+shlex.quote(str(cwd))
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:pid.exists() and pid.stat().st_size and cwd.exists() and cwd.stat().st_size,'actual shell receipts '+name)
        wait(lambda:state()['writable'] and not state()['draft'],'input committed '+name)
        identity=native['shell_identity'](pid);assert identity[1] is not None
        assert str(Path(f'/proc/{identity[0]}/fd/0').readlink())==tty.read_text().strip()
        assert str(Path(f'/proc/{identity[0]}/cwd').readlink())==cwd.read_text().strip()
        directories[name]=cwd.read_text().strip();identities[name]=identity;return identity
    def remote_focus(view):
        driver.type('#ssh-view-tab-list [data-ssh-view='+json.dumps(view)+']','\ue007')
        wait(lambda:state()['writable'] and any(r['id']==view and r['current'] for r in state()['remotes']),'explicit SSH select')
    def new_local(phase,duplicate=False):
        before=state();old_groups={g['id'] for g in before['groups']}
        selector=driver.execute("const s=arguments[0],b=document.querySelector(s);return b&&!b.disabled&&b.getClientRects().length?s:null",['#workspace-group-duplicate' if duplicate else '#new-local-tab'])
        assert selector,'New Local must be visible and enabled while SSH is active'
        driver.click(selector)
        wait(lambda:state()['writable'] and len(state()['groups'])==len(old_groups)+1 and group() not in old_groups,'one new independent local group '+phase)
        wait(lambda:any(r['current'] for r in state()['locals']) and not any(r['current'] for r in state()['remotes']),'new local owns active writer')
        assert state()['panes']==1 and state()['draft']=='',state()
        assert state()['focused']=='ime-input',state()
        return next(r['epoch'] for r in state()['locals'] if r['current'])
    def parked(view,attachment,phase):
        marker=owned/(phase+'.forbidden');command='touch '+shlex.quote(str(marker))+'\n'
        result=RELOAD['rpc'](driver,{'operation':'view','view_id':view,'action':{'operation':'request','command':{'kind':'write','owner':attachment,'bytes':list(command.encode())}}})
        message=result.get('error') or result.get('ok',{}).get('error','');assert 'suspended' in message.lower(),result
        assert not marker.exists();return message
    try:
        assert RELOAD['trace_install'](driver)
        driver.execute("""
          const original=window.fetch.bind(window),key=arguments[0];
          window.fetch=(url,options)=>{
            let action;try{action=JSON.parse(options?.body)?.action}catch{}
            const result=original(url,options);
            if(!String(url).endsWith('/ssh_terminal')||action?.operation!=='open')return result;
            return result.then(response=>response.clone().json().then(value=>{
              const body=value.response??value,view=value.view_id;
              if(view&&body.owner){const trace=JSON.parse(sessionStorage.getItem(key)||'{"owners":{}}');
                trace.owners[view]={view_id:view,owner:body.owner};sessionStorage.setItem(key,JSON.stringify(trace));}
              return response;
            },()=>response));
          };
        """,[RELOAD['TRACE']])
        if driver.execute("return document.querySelector('#new-ssh-tab').getClientRects().length>0"):driver.type('#new-ssh-tab','\ue007')
        driver.clear('#ssh-terminal-host');driver.type('#ssh-terminal-host','aether-qa');driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and bool(state()['remotes']),'standalone SSH writer')
        remote=next(r['id'] for r in state()['remotes'] if r['current']);remote_group=group()
        remote_dir=owned/'remote cwd with spaces';remote_dir.mkdir()
        remote_identity=send('remote','stty -echo; cd '+shlex.quote(str(remote_dir))+'; ')
        draft='touch '+shlex.quote(str(owned/'unsent-remote-command'));driver.type('#input',draft)
        attachment=wait(lambda:owner(remote),'exact observed remote owner')
        local1=new_local('standalone');send('local1')
        assert directories['local1']==pwd.getpwuid(os.getuid()).pw_dir,'local launch must use native default home cwd'
        assert native['birth'](remote_identity[0])==remote_identity[1]
        evidence['standalone_parked_error']=parked(remote,attachment,'standalone')
        remote_focus(remote);assert state()['draft']==draft
        driver.clear('#input');assert send('remote-after-first')==remote_identity
        assert directories['remote-after-first']==str(remote_dir)
        # Promote the newly created local into the existing remote group, then launch again from its SSH leaf.
        assert driver.execute("const s=document.querySelector('#split-pane-source');s.value=arguments[0];return s.value===arguments[0]",[local1])
        driver.type('#split-tab-columns','\ue007');wait(lambda:state()['panes']==2,'mixed group created')
        remote_focus(remote);wait(lambda:group()==remote_group,'original remote group identity')
        driver.type('#workspace-group-rename-open','\ue007');driver.type('#workspace-group-rename [name=title]','Duplicate SSH workspace');driver.type('#workspace-group-rename-save','\ue007')
        driver.type('#workspace-group-private-title','\ue007')
        driver.type('#workspace-group-pin','\ue007');driver.type('#workspace-group-mark','\ue007')
        before=next(g for g in saved()['groups'] if g['id']==remote_group)
        driver.type('#input',draft);attachment=wait(lambda:owner(remote),'reactivated exact remote owner')
        local2=new_local('mixed',duplicate=True);send('local2')
        copied=next(g for g in saved()['groups'] if g['id']==group()).get('metadata',{})
        assert copied.get('title')=='Duplicate SSH workspace' and copied.get('privateTitle') is True,copied
        assert not copied.get('pinned') and not copied.get('marked'),copied
        after=next(g for g in saved()['groups'] if g['id']==remote_group)
        assert after==before,(before,after)
        assert directories['local2']==pwd.getpwuid(os.getuid()).pw_dir,'duplicate from SSH must use native default local cwd'
        assert len(set(identities.values()))==3
        evidence['mixed_parked_error']=parked(remote,attachment,'mixed')
        remote_focus(remote);assert state()['draft']==draft and state()['panes']==2
        driver.clear('#input');assert send('remote-final')==remote_identity
        assert directories['remote-final']==str(remote_dir)
        assert not (owned/'unsent-remote-command').exists()
        evidence.update(identities=identities,directories=directories,new_local_epochs=[local1,local2],mixed_group_unchanged=True,remote_draft_preserved=True,result='passed')
        driver.type('#workspace-group-pin','\ue007')
        driver.close_terminal();wait(lambda:native['birth'](remote_identity[0])!=remote_identity[1],'owned remote closed')
        with BASE['window_fixture']['window_controls'](owned,args.backend) as controls:
            named,request,respond=controls;request(wait(lambda:named('Aether'),'owned native window'))
            outcome=wait(lambda:named('Close Aether') or (named('Aether') is None and 'closed'),'native cleanup')
            if outcome!='closed':respond(outcome,True)
            wait(lambda:named('Aether') is None,'cleanup closed')
    except Exception:
        try:evidence.update(state=state(),checkpoint=saved())
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        args.output.mkdir(parents=True,exist_ok=True);(args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256
    shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,
        terminal_flow=lambda driver,owned:exercise(driver,owned,args),accessibility=args.backend=='wayland')
    assert BASE['digest'](args.aether)==args.sha256
